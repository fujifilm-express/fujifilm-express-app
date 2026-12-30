# Prepara EfficientSAM-Ti: python objects.py encoder|decoder original.onnx salida.onnx
# Fija los tamaños, deja solo lo que usa la app y guarda los pesos con 8 bits.
import sys,tempfile,os,onnx,onnxruntime as ort,numpy as np
from onnx import helper as h,numpy_helper as nh
part,src,dst=sys.argv[1:4]
shapes,keep={'encoder':({'batched_images':(1,3,1024,1024)},['image_embeddings']),
 'decoder':({'image_embeddings':(1,256,64,64),'batched_point_coords':(1,1,2,2),'batched_point_labels':(1,1,2)},['onnx::Shape_1830','iou_predictions'])}[part]
m=onnx.load(src)
for i in m.graph.input:
    if i.name in shapes:
        d=i.type.tensor_type.shape; del d.dim[:]
        for v in shapes[i.name]: d.dim.add().dim_value=v
for i in [i for i in m.graph.input if i.name=='orig_im_size']: # siempre la misma: el mapa se amplía después
    m.graph.input.remove(i); m.graph.initializer.append(nh.from_array(np.array([1024,1024],'i8'),i.name))
with tempfile.TemporaryDirectory() as t:
    a,b=os.path.join(t,'a.onnx'),os.path.join(t,'b.onnx'); onnx.save(m,a)
    o=ort.SessionOptions(); o.graph_optimization_level=ort.GraphOptimizationLevel.ORT_ENABLE_BASIC; o.optimized_model_filepath=b
    ort.InferenceSession(a,o,providers=['CPUExecutionProvider']); m=onnx.load(b)
g=m.graph; made={o:n for n in g.node for o in n.output}; need=set(); st=list(keep)
while st:
    n=made.get(st.pop())
    if n is None or id(n) in need: continue
    need.add(id(n)); st+=list(n.input)
nodes=[n for n in g.node if id(n) in need]; used={i for n in nodes for i in n.input}
init,pre=[],[]
for i in g.initializer:
    if i.name not in used: continue
    a=nh.to_array(i)
    if a.dtype==np.float32 and a.size>2048: # una escala por canal
        ax=0 if a.ndim==4 else a.ndim-1; s=np.abs(a).max(axis=tuple(k for k in range(a.ndim) if k!=ax)); s[s==0]=1; s=(s/127).astype('f4')
        sh=[1]*a.ndim; sh[ax]=-1; p=f'w{len(pre)}'
        init+=[nh.from_array(np.round(a/s.reshape(sh)).clip(-127,127).astype('i1'),p+'q'),nh.from_array(s,p+'k'),nh.from_array(np.zeros(len(s),'i1'),p+'z')]
        pre.append(h.make_node('DequantizeLinear',[p+'q',p+'k',p+'z'],[i.name],axis=ax))
    else: init.append(i)
out={o.name:o for o in g.output}
G=h.make_graph(pre+nodes,part,[i for i in g.input if i.name in used],[out[k] for k in keep],init)
M=h.make_model(G,opset_imports=[h.make_opsetid('',17)],ir_version=8); onnx.checker.check_model(M); onnx.save(M,dst)
