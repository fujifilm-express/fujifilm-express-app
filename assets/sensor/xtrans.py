"""Calibra los pesos de `xtrans.bin`. Uso: python3 xtrans.py <carpeta> <salida>.

La carpeta lleva fotos de ISO bajo ya reducidas a la cuarta parte, como `<n>-<ancho>x<alto>.f32`: rojo, verde y azul
lineales, con los blancos de la cámara, en f32. Necesita numpy y unos 5 GB de memoria.
"""
import os,sys,glob
os.environ['OPENBLAS_NUM_THREADS']='3'
import numpy as np
from numpy.lib.stride_tricks import sliding_window_view as win
from multiprocessing import Pool
D=sys.argv[1]
CFA=np.array([1,1,2,1,1,0,2,0,1,0,2,1,1,1,2,1,1,0,1,1,0,1,1,2,0,2,1,2,0,1,1,1,0,1,1,2]).reshape(6,6)
FLOOR=.002; BANKS=[.0015,.005,.012,.03]; R=3; K=49; NC=18; SOFT=.5
DIRS=[(1,0),(1,1),(0,1),(-1,1)]; LEN=[1,1.3,1,1.3]
root=lambda v:np.sign(v+FLOOR)*np.sqrt(np.abs(v+FLOOR))
def load(f):
    w,h=map(int,os.path.basename(f)[:-4].split('-')[1].split('x')); return np.fromfile(f,'<f4').reshape(h,w,3)
def blur(a,s):
    k=np.exp(-np.arange(-2,3)**2/(2*s*s)); k/=k.sum(); p=np.pad(a,((2,2),(2,2),(0,0)),'edge')
    p=sum(k[i]*p[i:p.shape[0]-4+i] for i in range(5)); return sum(k[i]*p[:,i:p.shape[1]-4+i] for i in range(5))
def box(a,r):
    a=np.pad(a,r,mode='edge'); c=np.cumsum(np.cumsum(np.pad(a,((1,0),(1,0))),0,dtype='f8'),1); n=2*r+1
    return c[n:,n:]-c[:-n,n:]-c[n:,:-n]+c[:-n,:-n]
def classes(m,cf,sig):
    h,w=m.shape; g=cf==1; ds=[]
    for (dx,dy),l in zip(DIRS,LEN):
        q=np.roll(m,(-dy,-dx),(0,1)); qg=np.roll(g,(-dy,-dx),(0,1)); ok=g&qg
        ds.append((box(np.where(ok,np.abs(m-q),0),3)/np.maximum(box(ok.astype('f4'),3),1)/l).astype('f4'))
    d=np.stack(ds); k=d.argmin(0); lo=d.min(0); hi=d.max(0)
    a=np.take_along_axis(d,((k+1)%4)[None],0)[0]; b=np.take_along_axis(d,((k+3)%4)[None],0)[0]
    sec=k*2+(a<b); coh=(hi-lo)/(hi+lo+1e-9)
    c=np.where(coh>.4,10+sec,np.where(coh>.18,2+sec,1)); return np.where(d.mean(0)<1.6*sig,0,c)
def sample(f,b,seed):
    t=load(f); rng=np.random.default_rng(seed)
    if seed&1: t=t.transpose(1,0,2)
    if seed&2: t=t[::-1]
    if seed&4: t=t[:,::-1]
    h,w=t.shape[:2]; cf=CFA[np.arange(h)[:,None]%6,np.arange(w)[None]%6]
    m=np.take_along_axis(blur(t,SOFT),cf[...,None],2)[...,0]
    m=root(m)+rng.normal(size=m.shape).astype('f4')*BANKS[b]*np.where(cf==1,1,1.25).astype('f4')
    return m.astype('f4'),root(t).astype('f4'),cf
def groups(m,cf,sig):
    h,w=m.shape; c=classes(m,cf,sig); yy,xx=np.mgrid[:h,:w]
    ph=(yy%6)*3+xx%3; sw=(xx%6)>=3; g=ph*NC+c
    s=(slice(R,h-R),slice(R,w-R)); return g[s],sw[s],win(m,(7,7)),s
def one(a):
    f,b,seed=a; m,t,cf=sample(f,b,seed); g,sw,W,s=groups(m,cf,BANKS[b]); t=t[s]
    t=np.where(sw[...,None],t[...,::-1],t).reshape(-1,3)
    o=np.argsort(g.ravel(),kind='stable'); gs=g.ravel()[o]; cut=np.searchsorted(gs,np.arange(18*NC+1))
    A=np.zeros((18*NC,K,K)); B=np.zeros((18*NC,K,3)); ww=g.shape[1]
    for i in range(18*NC):
        j=o[cut[i]:cut[i+1]]
        if len(j): X=W[j//ww,j%ww].reshape(-1,K); A[i]=X.T@X; B[i]=X.T@t[j]
    return b,A,B
if __name__=='__main__':
    F=sorted(glob.glob(D+'/*.f32'),key=lambda p:int(os.path.basename(p).split('-')[0])); hold=[F[i] for i in (3,10,17)]; F=[f for f in F if f not in hold]
    A=np.zeros((4,18*NC,K,K)); B=np.zeros((4,18*NC,K,3))
    with Pool(4) as p:
        for b,a,c in p.imap_unordered(one,[(f,b,i*5+b) for i,f in enumerate(F) for b in range(4)]): A[b]+=a; B[b]+=c
    C=np.zeros((4,18,NC,K,3),'f4'); P=np.zeros((4,18,K,3))
    for b in range(4):
        for ph in range(18):
            a=A[b,ph*NC:ph*NC+NC]; c=B[b,ph*NC:ph*NC+NC]; s=a.sum(0); l=np.trace(s)/K*1e-6
            P[b,ph]=np.linalg.solve(s+l*np.eye(K),c.sum(0)); q=3e-6*np.trace(s)/K*1
            for k in range(NC): C[b,ph,k]=np.linalg.solve(a[k]+q*np.eye(K),c[k]+q*P[b,ph])
    C+=(1-C.sum(3,keepdims=True))/K # un gris sale igual de claro
    q=np.rint(C.transpose(0,1,2,4,3)*16384); assert np.abs(q).max()<32767
    q.astype('<i2').tofile(sys.argv[2])
    for f in hold:
        for b in range(4):
            m,t,cf=sample(f,b,0); g,sw,W,s=groups(m,cf,BANKS[b]); t=t[s]; e=[]
            for T in (C[b].reshape(-1,K,3),np.repeat(P[b],NC,0)):
                y=np.zeros_like(t)
                for r in range(0,g.shape[0],64): y[r:r+64]=np.einsum('hwk,hwkc->hwc',W[r:r+64].reshape(-1,g.shape[1],K),T[g[r:r+64]].astype('f4'),optimize=True)
                y=np.where(sw[...,None],y[...,::-1],y); e.append([round(float(-10*np.log10(((y-t)[...,c]**2).mean())),1) for c in range(3)])
            print(os.path.basename(f)[:3],'ruido',BANKS[b],'por clase',e[0],'unico',e[1],flush=True)
