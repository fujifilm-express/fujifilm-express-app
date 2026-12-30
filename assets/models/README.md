# Modelos de la selección automática

Van dentro del ejecutable y los usa `crates/engine/src/segment.rs`. `subject` y `sky` son dos redes [U²-Net](https://github.com/xuebinqin/U-2-Net) pequeñas, y las dos `object` son [EfficientSAM](https://github.com/yformer/EfficientSAM), que mira la foto una vez y después responde a cada objeto señalado. Ninguna está reentrenada.

| Archivo | Origen | Licencia |
|---|---|---|
| `subject.onnx` | `u2netp`, de los autores de U²-Net, en la versión ONNX de [rembg](https://github.com/danielgatis/rembg/releases/tag/v0.0.0) (SHA-256 `309c8469258dda742793dce0ebea8e6dd393174f89934733ecc8b14c76f4ddd8`) | Apache 2.0 |
| `sky.onnx` | `skysegsmall_sim-opt-fp16`, de [xiongzhu666](https://github.com/xiongzhu666/Sky-Segmentation-and-Post-processing) | MIT |
| `object-look.onnx` | Codificador de EfficientSAM‑Ti, de [sus autores](https://huggingface.co/yunyangx/EfficientSAM) (SHA-256 `84ed466ffcc5c1f8d08409bc34a23bb364ab2c15e402cb12d4335a42be0e0951`) | Apache 2.0 |
| `object-pick.onnx` | Decodificador de EfficientSAM‑Ti, de los mismos (SHA-256 `a62f8fa5ea080447c0689418d69e58f1e83e0b7adf9c142e2bd9bcc8045c0b11`) | Apache 2.0 |

Cambios respecto a los originales:

- `sky`: pasado de ncnn a ONNX con `ncnn_to_onnx.py` y reducido con `shrink.py`.
- `subject`: pasado a la versión 17 de ONNX con `onnx.version_converter` y reducido con `shrink.py` y su tercer argumento. Con 8 bits perdía mucha precisión.
- `object-look` y `object-pick`: tamaños fijos, partes constantes ya calculadas y pesos de 8 bits con `objects.py`. Frente a los originales, las zonas coinciden en un 99 % o más.

Si se cambia un modelo, las máscaras ya guardadas pueden cambiar un poco: el retoque guarda qué se buscó, no el resultado.
