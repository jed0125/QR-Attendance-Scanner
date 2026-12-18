import { QR_CENTER_LOGO, LOGO_URL } from "./site-config.js";

let logoImagePromise = null;

/**
 * Load the school logo once for drawing in the middle of a QR code.
 * Resolves to null when the image cannot be loaded.
 * @returns {Promise<HTMLImageElement|null>}
 */
export function loadLogoImage() {
  if (!logoImagePromise) {
    logoImagePromise = new Promise((resolve) => {
      const img = new Image();
      img.decoding = "async";
      img.onload = () => resolve(img);
      img.onerror = () => {
        console.warn("School logo failed to load; using the fallback mark.");
        resolve(null);
      };
      img.src = LOGO_URL;
    });
  }
  return logoImagePromise;
}

export function roundedRect(ctx, x, y, width, height, radius) {
  if (typeof ctx.roundRect === "function") {
    ctx.beginPath();
    ctx.roundRect(x, y, width, height, radius);
    return;
  }
  const r = Math.min(radius, width / 2, height / 2);
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + width - r, y);
  ctx.quadraticCurveTo(x + width, y, x + width, y + r);
  ctx.lineTo(x + width, y + height - r);
  ctx.quadraticCurveTo(x + width, y + height, x + width - r, y + height);
  ctx.lineTo(x + r, y + height);
  ctx.quadraticCurveTo(x, y + height, x, y + height - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

/**
 * Draw the school logo in the middle of the QR.
 * Logo is at most 18% of the QR width, on a white rounded square.
 */
export function drawCenterLogo(canvas, logoImage) {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  const qrSize = canvas.width;
  const logoSize = Math.floor(qrSize * 0.18);
  const padding = Math.max(3, Math.round(qrSize * 0.018));
  const x = (qrSize - logoSize) / 2;
  const y = (qrSize - logoSize) / 2;

  ctx.save();
  ctx.fillStyle = "#ffffff";
  roundedRect(
    ctx,
    x - padding,
    y - padding,
    logoSize + padding * 2,
    logoSize + padding * 2,
    Math.max(4, Math.round(qrSize * 0.03))
  );
  ctx.fill();
  ctx.drawImage(logoImage, x, y, logoSize, logoSize);
  ctx.restore();
}

/**
 * Render a QR code into a container.
 * When QR_CENTER_LOGO is true, the shared logo-with-QR helper draws the
 * school logo in the middle. Returns the canvas and the logo draw promise.
 *
 * @param {HTMLElement} container
 * @param {string} text
 * @param {Object} [options]
 * @param {number} [options.width=260]
 * @param {number} [options.height=260]
 * @param {string} [options.colorDark="#0B2A14"]
 * @returns {{canvas: HTMLCanvasElement|null, logoPromise: Promise<HTMLImageElement|null>}}
 */
export function renderQrCode(container, text, options = {}) {
  container.replaceChildren();

  if (typeof window.QRCode !== "function") {
    throw new Error("QR_CODE_LIBRARY_NOT_LOADED");
  }

  const width = options.width ?? 260;
  const height = options.height ?? 260;
  const colorDark = options.colorDark ?? "#0B2A14";

  const qrOptions = {
    text,
    width,
    height,
    colorDark,
    colorLight: "#ffffff",
    correctLevel: QR_CENTER_LOGO ? window.QRCode.CorrectLevel.H : window.QRCode.CorrectLevel.M
  };

  new window.QRCode(container, qrOptions);
  const canvas = container.querySelector("canvas");

  let logoPromise = Promise.resolve(null);
  if (QR_CENTER_LOGO && canvas) {
    logoPromise = loadLogoImage().then((logoImage) => {
      if (logoImage && canvas) {
        drawCenterLogo(canvas, logoImage);
      }
      return logoImage;
    });
  }

  return { canvas, logoPromise };
}
