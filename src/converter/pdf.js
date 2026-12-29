/** Writes a PDF with one JPEG picture on each page: [{ width, height, jpeg }]. */
function picturesToPdf(pages) {
  const chunks = [];
  const offsets = []; // where each numbered object starts
  let length = 0;
  const add = (data) => {
    const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data;
    chunks.push(bytes);
    length += bytes.length;
  };
  const object = (number, dictionary, stream) => {
    offsets[number] = length;
    add(`${number} 0 obj\n<<${dictionary}${stream ? `/Length ${stream.length}` : ''}>>\n`);
    if (stream) { add('stream\n'); add(stream); add('\nendstream\n'); }
    add('endobj\n');
  };

  add('%PDF-1.4\n');
  add(new Uint8Array([37, 226, 227, 207, 211, 10])); // marks the file as binary
  object(1, '/Type/Catalog/Pages 2 0 R');
  object(2, `/Type/Pages/Count ${pages.length}/Kids[${pages.map((_page, i) => `${3 + i * 3} 0 R`).join(' ')}]`);
  pages.forEach(({ width, height, jpeg }, i) => {
    const page = 3 + i * 3;
    const [w, h] = [960, Math.round(960 * height / width)];
    object(page, `/Type/Page/Parent 2 0 R/MediaBox[0 0 ${w} ${h}]/Resources<</XObject<</P ${page + 1} 0 R>>>>/Contents ${page + 2} 0 R`);
    object(page + 1, `/Type/XObject/Subtype/Image/Width ${width}/Height ${height}/ColorSpace/DeviceRGB/BitsPerComponent 8/Filter/DCTDecode`, jpeg);
    object(page + 2, '', new TextEncoder().encode(`q ${w} 0 0 ${h} 0 0 cm /P Do Q`));
  });
  const table = length;
  add(`xref\n0 ${offsets.length}\n0000000000 65535 f \n` + offsets.slice(1).map((at) => `${String(at).padStart(10, '0')} 00000 n \n`).join(''));
  add(`trailer\n<</Size ${offsets.length}/Root 1 0 R>>\nstartxref\n${table}\n%%EOF\n`);

  const file = new Uint8Array(length);
  let at = 0;
  for (const chunk of chunks) { file.set(chunk, at); at += chunk.length; }
  return file;
}
