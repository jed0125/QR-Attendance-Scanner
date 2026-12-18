import { SCHOOL_TAGLINE, LOGO_URL, applySiteConfig, getActiveSchoolName } from "./site-config.js";

/**
 * Fallback logo mark (inline SVG) used when img/school-logo.png cannot load.
 * Built with createElementNS so it is safe to inject without innerHTML.
 */
export function createLogoMark(className = "logo-mark") {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 28 28");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "2");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("class", className);

  for (const [x, y] of [[3, 3], [17, 3], [3, 17]]) {
    const rect = document.createElementNS("http://www.w3.org/2000/svg", "rect");
    rect.setAttribute("x", String(x));
    rect.setAttribute("y", String(y));
    rect.setAttribute("width", "8");
    rect.setAttribute("height", "8");
    rect.setAttribute("rx", "1");
    svg.appendChild(rect);
  }

  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", "M17 17h3v3h-3zM22 22h3M22 17v2");
  svg.appendChild(path);

  return svg;
}

/**
 * Round school logo with a text-free SVG fallback.
 * @param {string} className
 * @returns {HTMLImageElement|SVGElement}
 */
export function createLogoImage(className = "brand-logo") {
  const img = document.createElement("img");
  img.className = className;
  img.src = LOGO_URL;
  img.alt = "";
  img.width = 56;
  img.height = 56;
  img.decoding = "async";
  img.loading = "eager";

  img.addEventListener("error", () => {
    // TODO-SCHOOL-CONFIRM: replace img/school-logo.png with the official school logo.
    const fallback = createLogoMark(`${className} logo-mark`);
    img.replaceWith(fallback);
  }, { once: true });

  return img;
}

/**
 * Build the shared brand block: round logo + school name + tagline.
 * All text is set with textContent.
 */
export function createBrandBlock() {
  const brand = document.createElement("div");
  brand.className = "header-brand";

  brand.appendChild(createLogoImage("brand-logo"));

  const copy = document.createElement("div");
  copy.className = "header-copy";

  const schoolName = document.createElement("span");
  schoolName.className = "school-name";
  schoolName.textContent = getActiveSchoolName();
  copy.appendChild(schoolName);

  const tagline = document.createElement("span");
  tagline.className = "school-tagline";
  tagline.textContent = SCHOOL_TAGLINE;
  copy.appendChild(tagline);

  brand.appendChild(copy);
  return { brand, copy };
}

/**
 * Header for public pages (registration, login, parent portal).
 * No staff nav and no Firestore reads.
 * @param {HTMLElement} headerContainer - element with class "site-header"
 */
export function buildPublicHeader(headerContainer) {
  if (!headerContainer) return;

  headerContainer.replaceChildren();
  headerContainer.classList.add("site-header--public");

  const inner = document.createElement("div");
  inner.className = "site-header-inner";

  const top = document.createElement("div");
  top.className = "site-header-top";

  const { brand } = createBrandBlock();
  top.appendChild(brand);
  inner.appendChild(top);
  headerContainer.appendChild(inner);

  // Keep school name/tagline/favicon in sync with site-config.js.
  applySiteConfig();
}
