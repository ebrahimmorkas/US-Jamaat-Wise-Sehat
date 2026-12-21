// Page 1 of a PDF drawn as a picture (for previews). pdf.js is loaded only when this is first used.
let lib;
async function pdfjs() {
  if (!lib) {
    lib = Promise.all([import("pdfjs-dist"), import("pdfjs-dist/build/pdf.worker.min.mjs?url")]).then(([p, w]) => {
      p.GlobalWorkerOptions.workerSrc = w.default;
      return p;
    });
  }
  return lib;
}

/**
 * @param {Blob} blob  the PDF
 * @param {number} pxPerMm  how sharp (pixels per millimetre of the page)
 * @returns {Promise<string>} a JPEG data URL of the whole page
 */
export async function pdfPageImage(blob, pxPerMm) {
  const p = await pdfjs();
  const doc = await p.getDocument({ data: new Uint8Array(await blob.arrayBuffer()) }).promise;
  try {
    const page = await doc.getPage(1);
    const viewport = page.getViewport({ scale: (pxPerMm * 25.4) / 72 });
    const canvas = document.createElement("canvas");
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
    await page.render({ canvasContext: canvas.getContext("2d"), viewport, canvas }).promise;
    return canvas.toDataURL("image/jpeg", 0.88);
  } finally {
    doc.destroy();
  }
}
