# Reduce los pesos a 8 bits, o a 16 en dos capas si hay un tercer argumento: python shrink.py entrada.onnx salida.onnx [16]
import sys,onnx,numpy as np
from onnx import helper as h,numpy_helper as nh,TensorProto as T
src,dst=sys.argv[1:3]; m=onnx.load(src); g=m.graph; out=g.output[0].name
# solo los nodos que hacen falta para la primera salida
made={o:n for n in g.node for o in n.output}; need=set(); st=[out]
while st:
    t=st.pop(); n=made.get(t)
    if n is None or id(n) in need: continue
    need.add(id(n)); st+=list(n.input)
nodes=[n for n in g.node if id(n) in need]; used={i for n in nodes for i in n.input}
W={n.input[1] for n in nodes if n.op_type=='Conv'}
init=[];pre=[]
for i in g.initializer:
    if i.name not in used: continue
    a=nh.to_array(i)
    if i.name in W and a.size>64:
        s=np.abs(a).max(axis=(1,2,3)); s[s==0]=1; s=(s/127).astype('f4')
        q=np.round(a/s[:,None,None,None]).clip(-127,127).astype('i1'); parts=[(q,s)]
        if len(sys.argv)>3: # segunda capa con lo que se pierde al redondear
            t=s/254; parts.append((np.round((a-q*s[:,None,None,None])/t[:,None,None,None]).clip(-127,127).astype('i1'),t))
        names=[]
        for n,(q,s) in enumerate(parts):
            p=f'{i.name}_{n}'; o=p+'_f' if len(parts)>1 else i.name; names.append(o)
            init+=[nh.from_array(q,p+'q'),nh.from_array(s.astype('f4'),p+'k'),nh.from_array(np.zeros(len(s),'i1'),p+'z')]
            pre.append(h.make_node('DequantizeLinear',[p+'q',p+'k',p+'z'],[o],axis=0))
        if len(parts)>1: pre.append(h.make_node('Add',names,[i.name]))
    else: init.append(i)
G=h.make_graph(pre+nodes,g.name,[i for i in g.input if i.name not in {x.name for x in g.initializer}],[g.output[0]],init)
v=max(13,[o.version for o in m.opset_import if o.domain==''][0]); print('opset',v,{n.op_type for n in nodes},len(nodes))
M=h.make_model(G,opset_imports=[h.make_opsetid('',v)],ir_version=8); onnx.checker.check_model(M); onnx.save(M,dst)
