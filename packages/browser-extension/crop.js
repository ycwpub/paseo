/** Coordinates are CSS viewport pixels; screenshot dimensions determine the actual scale. */
export async function cropScreenshot(dataUrl, rect, viewport) {
  if (
    !/^data:image\/(png|jpeg);base64,[A-Za-z0-9+/]+={0,2}$/.test(dataUrl) ||
    !rect ||
    !viewport ||
    ![rect.x, rect.y, rect.width, rect.height, viewport.width, viewport.height].every(
      Number.isFinite,
    ) ||
    rect.width <= 0 ||
    rect.height <= 0 ||
    viewport.width <= 0 ||
    viewport.height <= 0
  )
    throw new Error("Invalid screenshot crop");
  const image = await createImageBitmap(await (await fetch(dataUrl)).blob());
  try {
    const sx = image.width / viewport.width,
      sy = image.height / viewport.height;
    const x = Math.max(0, rect.x),
      y = Math.max(0, rect.y);
    const width = Math.min(viewport.width, rect.x + rect.width) - x;
    const height = Math.min(viewport.height, rect.y + rect.height) - y;
    if (width <= 0 || height <= 0) throw new Error("Screenshot crop is outside the viewport");
    const scale = Math.min(1, 1600 / (width * sx), 1600 / (height * sy));
    const canvas = new OffscreenCanvas(
      Math.max(1, Math.round(width * sx * scale)),
      Math.max(1, Math.round(height * sy * scale)),
    );
    canvas
      .getContext("2d")
      .drawImage(image, x * sx, y * sy, width * sx, height * sy, 0, 0, canvas.width, canvas.height);
    const blob = await canvas.convertToBlob({ type: "image/jpeg", quality: 0.7 });
    if (blob.size > 1_000_000) throw new Error("Cropped screenshot exceeds byte budget");
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let binary = "";
    for (let offset = 0; offset < bytes.length; offset += 8192)
      binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
    return {
      mediaType: "image/jpeg",
      data: btoa(binary),
      width: canvas.width,
      height: canvas.height,
    };
  } finally {
    image.close();
  }
}
