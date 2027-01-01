# Pesos para reconstruir el sensor

`xtrans.bin` va dentro del ejecutable y lo usa `crates/engine/src/xtrans.rs`. El sensor X-Trans mide un solo color en cada punto; estos pesos dicen cómo sacar los otros dos de los 49 puntos de alrededor.

- **Qué hay dentro:** 4 niveles de ruido × 18 sitios de la rejilla × 18 clases de detalle × 3 colores × 49 puntos, en enteros de 16 bits divididos entre 16384.
- **De dónde salen:** `xtrans.py` los calcula por mínimos cuadrados. Parte de fotos de una X-T4 reducidas, en las que cada punto tiene sus tres colores, simula lo que mediría el sensor y busca los pesos que mejor recuperan el original. Son medias de millones de puntos: no contienen ninguna imagen.
- **Licencia:** la del proyecto.

Las clases y los niveles de ruido de `xtrans.py` y de `xtrans.rs` tienen que coincidir. Si cambian los pesos, hay que subir `RAW_LOOK` (`library/mod.rs`).
