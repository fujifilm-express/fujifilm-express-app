# Convierte el modelo de cielo de ncnn a ONNX: python ncnn_to_onnx.py modelo.param modelo.bin salida.onnx
import sys,struct,numpy as np,onnx
from onnx import helper as h,TensorProto as T,numpy_helper as nh
P,B,O=sys.argv[1:4]
raw=open(B,'rb').read(); pos=0; nodes=[];init=[];lines=open(P).read().split('\n')[2:]
kinds=set();outs=[]
for l in lines:
    f=l.split()
    if not f: continue
    t,name,ni,no=f[0],f[1],int(f[2]),int(f[3]); I=f[4:4+ni]; Ou=f[4+ni:4+ni+no]; p={}
    for x in f[4+ni+no:]:
        k,v=x.split('='); p[int(k)]=v
    g=lambda k,d=0:int(p.get(k,d))
    if t=='Input': continue
    if t=='Convolution':
        n,k,dil,st,pad,bias,ws,act=g(0),g(1),g(2,1),g(3,1),g(4),g(5),g(6),g(9)
        tag=struct.unpack_from('<I',raw,pos)[0]; pos+=4; assert tag==0x01306B47,hex(tag)
        w=np.frombuffer(raw,'<f2',ws,pos).astype('f4'); pos+=(ws*2+3)//4*4
        w=w.reshape(n,ws//(n*k*k),k,k); init.append(nh.from_array(w,name+'_w')); inp=[I[0],name+'_w']
        if bias: init.append(nh.from_array(np.frombuffer(raw,'<f4',n,pos).copy(),name+'_b')); pos+=4*n; inp.append(name+'_b')
        o=Ou[0] if not act else name+'_c'
        nodes.append(h.make_node('Conv',inp,[o],kernel_shape=[k,k],dilations=[dil]*2,strides=[st]*2,pads=[pad]*4))
        if act: assert act in(1,4); nodes.append(h.make_node('Relu' if act==1 else 'Sigmoid',[o],Ou))
        if act==4: outs.insert(0,Ou[0])
    elif t=='Split':
        for o in Ou: nodes.append(h.make_node('Identity',I,[o]))
    elif t=='Pooling': kinds.add(str(p)); nodes.append(h.make_node('MaxPool',I,Ou,kernel_shape=[g(1)]*2,strides=[g(2)]*2,ceil_mode=1))
    elif t=='Concat': nodes.append(h.make_node('Concat',I,Ou,axis=1))
    elif t=='BinaryOp': assert g(0)==0; nodes.append(h.make_node('Add',I,Ou))
    elif t=='Sigmoid': nodes.append(h.make_node('Sigmoid',I,Ou)); outs.append(Ou[0])
    elif t=='Interp':
        kinds.add('interp type %s align %s'%(p.get(0),p.get(6,0))); s=name+'_s'
        init.append(nh.from_array(np.array([g(3),g(4)],'i8'),s)); nodes.append(('R',I,Ou,s))
    else: raise Exception(t)
print(pos,len(raw),kinds,outs)
fix=[]
for n in nodes:
    if isinstance(n,tuple):
        _,I,Ou,s=n
        init.append(nh.from_array(np.array([],'f4'),s+'e')) 
        # sizes completos: canales desconocidos, se sacan con Shape
        a=s+'x'; fix+= [h.make_node('Shape',I,[a+'0'],end=2),h.make_node('Concat',[a+'0',s],[a+'1'],axis=0),h.make_node('Resize',[I[0],'','',a+'1'],Ou,mode='linear',coordinate_transformation_mode='half_pixel')]
    else: fix.append(n)
init=[i for i in init if not i.name.endswith('_se')]
g=h.make_graph(fix,'sky',[h.make_tensor_value_info('input.1',T.FLOAT,[1,3,384,384])],[h.make_tensor_value_info(outs[0],T.FLOAT,[1,1,384,384])],init)
m=h.make_model(g,opset_imports=[h.make_opsetid('',17)],ir_version=8); onnx.checker.check_model(m); onnx.save(m,O)
