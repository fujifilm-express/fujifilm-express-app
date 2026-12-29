import { readFile, writeFile } from 'node:fs/promises';

export async function readSidecarRating(file) {
  const m = (await readFile(file, 'utf8')).match(/xmp:Rating(?:="|>)\s*(-?\d)/);
  return m ? Number(m[1]) : null;
}

/** Crea el sidecar, o cambia solo la puntuación si ya existe (exiftool deja copia *_original). */
export async function writeSidecarRating(file, rating, exiftool) {
  const xml = `<?xpacket begin="\uFEFF" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/">
 <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
  <rdf:Description rdf:about="" xmlns:xmp="http://ns.adobe.com/xap/1.0/" xmp:Rating="${rating}"/>
 </rdf:RDF>
</x:xmpmeta>
<?xpacket end="w"?>
`;
  try {
    await writeFile(file, xml, { flag: 'wx' }); // wx: nunca pisa un fichero existente
  } catch (e) {
    if (e.code !== 'EEXIST') throw e;
    await exiftool.write(file, { 'XMP-xmp:Rating': rating });
  }
}
