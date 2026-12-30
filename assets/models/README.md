# Modelos de la selección automática

Van dentro del ejecutable y los usa `crates/engine/src/segment.rs`. Son dos redes [U²-Net](https://github.com/xuebinqin/U-2-Net) pequeñas, sin reentrenar.

| Archivo | Origen | Licencia |
|---|---|---|
| `subject.onnx` | `u2netp`, de los autores de U²-Net, en la versión ONNX de [rembg](https://github.com/danielgatis/rembg/releases/tag/v0.0.0) (SHA-256 `309c8469258dda742793dce0ebea8e6dd393174f89934733ecc8b14c76f4ddd8`) | Apache 2.0 |
| `sky.onnx` | `skysegsmall_sim-opt-fp16`, de [xiongzhu666](https://github.com/xiongzhu666/Sky-Segmentation-and-Post-processing) | MIT |

Cambios respecto a los originales:

- `sky`: pasado de ncnn a ONNX con `ncnn_to_onnx.py` y reducido con `shrink.py`.
- `subject`: pasado a la versión 17 de ONNX con `onnx.version_converter` y reducido con `shrink.py` y su tercer argumento. Con 8 bits perdía mucha precisión.

Si se cambia un modelo, las máscaras ya guardadas pueden cambiar un poco: el retoque guarda qué se buscó, no el resultado.
