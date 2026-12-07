/* 사진 줄이기를 화면 스레드 밖에서 한다.
 * 1200만 화소 카메라 사진을 풀고 줄이는 데 폰에서 0.5~1초가 걸리는데, 이 동안 화면이 멈추지 않게 한다.
 * 받는 것: { id, file, sizes: [{ max, q }] }  돌려주는 것: { id, ok, blobs } (sizes 순서대로 JPEG) */
self.onmessage = async function (e) {
  var d = e.data;
  try {
    var bmp = await createImageBitmap(d.file, { imageOrientation: "from-image" });
    var out = [];
    for (var i = 0; i < d.sizes.length; i++) {
      var s = Math.min(1, d.sizes[i].max / Math.max(bmp.width, bmp.height));
      var w = Math.max(1, Math.round(bmp.width * s)), h = Math.max(1, Math.round(bmp.height * s));
      var c = new OffscreenCanvas(w, h), g = c.getContext("2d");
      g.imageSmoothingQuality = "high";
      g.drawImage(bmp, 0, 0, w, h);
      out.push(await c.convertToBlob({ type: "image/jpeg", quality: d.sizes[i].q }));
    }
    bmp.close();
    self.postMessage({ id: d.id, ok: true, blobs: out });
  } catch (err) {
    self.postMessage({ id: d.id, ok: false, error: String((err && err.message) || err) });
  }
};
