import { getCurrentStaff, signOutAndRedirect } from "./auth-guard.js";
import { applySiteConfig, setSchoolNameFromSettings } from "./site-config.js";
import { createBrandBlock, createLogoMark } from "./brand.js";
import { initSchoolSettings } from "./school-settings.js";

/**
 * Staff navigation links configuration.
 * Each link has: href, label, isAdminOnly (optional)
 */
export const NAV_LINKS = [
  { href: "dashboard.html", label: "Today", isAdminOnly: false },
  { href: "approvals.html", label: "Approvals", isAdminOnly: false },
  { href: "students.html", label: "Students", isAdminOnly: false },
  { href: "reports.html", label: "Reports", isAdminOnly: false },
  { href: "posts.html", label: "Announcements", isAdminOnly: true },
  { href: "settings.html", label: "Settings", isAdminOnly: true },
  { href: "backup.html", label: "Backup", isAdminOnly: true }
];

// Re-exported so existing imports keep working.
export { createLogoMark };

/**
 * Build the shared staff header + nav into a header container.
 * This is the one place to edit the staff header/navigation.
 * Built with createElement and textContent only (no innerHTML).
 *
 * @param {HTMLElement} headerContainer - element with class "site-header"
 * @param {Object} options
 * @param {string} options.currentPage - current page href, e.g. "dashboard.html"
 * @param {boolean} options.includeScannerButton - show yellow "Open scanner" button
 * @param {Function} options.onSignOut - sign out callback
 */
export function buildStaffHeader(headerContainer, { currentPage, includeScannerButton = true, onSignOut }) {
  if (!headerContainer) return;

  // Preserve the page-specific title/subtitle already in the page header.
  const existingTitle = headerContainer.querySelector(".page-title")?.textContent?.trim() || "";
  const existingSubtitle = headerContainer.querySelector(".subtitle")?.textContent?.trim() || "";

  headerContainer.replaceChildren();
  headerContainer.classList.remove("site-header--public");

  const staff = getCurrentStaff();

  const inner = document.createElement("div");
  inner.className = "site-header-inner";

  const top = document.createElement("div");
  top.className = "site-header-top";

  const { brand, copy } = createBrandBlock();

  if (existingTitle) {
    const pageTitle = document.createElement("h1");
    pageTitle.className = "page-title";
    pageTitle.id = "page-title";
    pageTitle.textContent = existingTitle;
    copy.appendChild(pageTitle);
  }

  top.appendChild(brand);

  // Nav
  const nav = document.createElement("nav");
  nav.className = "nav-bar";
  nav.setAttribute("aria-label", "Staff navigation");

  const links = NAV_LINKS.filter(
    (link) => !link.isAdminOnly || (staff && staff.role === "admin")
  );

  links.forEach((link, index) => {
    if (index > 0) {
      const sep = document.createElement("span");
      sep.className = "nav-separator";
      sep.setAttribute("aria-hidden", "true");
      sep.textContent = "·";
      nav.appendChild(sep);
    }

    const isActive = link.href === currentPage;
    const a = document.createElement("a");
    a.href = link.href;
    a.className = "nav-link" + (isActive ? " active" : "");
    a.textContent = link.label;
    if (isActive) {
      a.setAttribute("aria-current", "page");
    }
    nav.appendChild(a);
  });

  // Yellow "Open scanner" button
  if (includeScannerButton) {
    const sep = document.createElement("span");
    sep.className = "nav-separator";
    sep.setAttribute("aria-hidden", "true");
    sep.textContent = "·";
    nav.appendChild(sep);

    const openScanner = document.createElement("a");
    openScanner.href = "scanner.html";
    openScanner.className = "nav-btn-open";
    openScanner.setAttribute("role", "button");
    openScanner.textContent = "Open scanner";
    nav.appendChild(openScanner);
  }

  // Sign out
  const sep = document.createElement("span");
  sep.className = "nav-separator";
  sep.setAttribute("aria-hidden", "true");
  sep.textContent = "·";
  nav.appendChild(sep);

  const signoutBtn = document.createElement("button");
  signoutBtn.type = "button";
  signoutBtn.className = "nav-signout";
  signoutBtn.id = "signout-button";
  signoutBtn.textContent = "Sign out";
  if (typeof onSignOut === "function") {
    signoutBtn.addEventListener("click", onSignOut);
  }
  nav.appendChild(signoutBtn);

  top.appendChild(nav);
  inner.appendChild(top);

  if (existingSubtitle) {
    const subtitle = document.createElement("p");
    subtitle.className = "subtitle";
    subtitle.textContent = existingSubtitle;
    inner.appendChild(subtitle);
  }

  headerContainer.appendChild(inner);

  // Ensure site config text and favicons are synced
  applySiteConfig();
}

/**
 * Initialize the staff navigation for a page.
 * Call this after the auth guard resolves.
 * @param {string} currentPage - current page href, e.g. "dashboard.html"
 * @param {Object} [options]
 * @param {boolean} [options.includeScannerButton] - show yellow "Open scanner" button (default: true except on scanner.html)
 */
export function initStaffNav(currentPage, options = {}) {
  const headerContainer = document.querySelector(".site-header");
  if (!headerContainer) return;

  buildStaffHeader(headerContainer, {
    currentPage,
    includeScannerButton: options.includeScannerButton ?? (currentPage !== "scanner.html"),
    onSignOut: signOutAndRedirect
  });

  // Resolve settings/school.schoolName for authenticated pages.
  initSchoolSettings().then((loaded) => {
    setSchoolNameFromSettings(loaded);
  }).catch(() => {});
}
