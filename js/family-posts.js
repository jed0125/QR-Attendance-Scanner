/**
 * Parent portal school posts (announcements) panel.
 * Loaded dynamically from parent.js inside try/catch so a blocked/failed file
 * never breaks the portal. No student data is stored in posts.
 */

import {
  collection,
  query,
  orderBy,
  limit,
  getDocs
} from "https://www.gstatic.com/firebasejs/13.1.0/firebase-firestore.js";

export const POSTS_LIMIT = 30;
export const LAST_SEEN_STORAGE_KEY = "postsLastSeen";

export function timestampMillis(timestamp) {
  if (!timestamp) return 0;
  if (typeof timestamp === "number") return timestamp;
  if (timestamp instanceof Date) return timestamp.getTime();
  if (typeof timestamp.toMillis === "function") return timestamp.toMillis();
  if (typeof timestamp.seconds === "number") {
    return timestamp.seconds * 1000 +
      (timestamp.nanoseconds ? Math.floor(timestamp.nanoseconds / 1000000) : 0);
  }
  if (typeof timestamp === "string") {
    const parsed = new Date(timestamp).getTime();
    return Number.isFinite(parsed) ? parsed : 0;
  }
  return 0;
}

export function parseGradeSection(gradeSection) {
  const raw = String(gradeSection || "").trim();
  if (!raw) return { grade: "", section: "" };
  const parts = raw.split(/\s+[-–—]\s+/);
  if (parts.length >= 2) {
    return {
      grade: parts[0].trim(),
      section: parts.slice(1).join(" - ").trim()
    };
  }
  return { grade: raw, section: "" };
}

function normalizeAudienceValue(value) {
  return String(value || "").trim().toLowerCase().replace(/\s+/g, " ");
}

export function studentMatchesAudience(student, audience) {
  if (!audience || typeof audience !== "object") return false;
  if (audience.type === "all") return true;
  const raw = student && typeof student.gradeSection === "string" ? student.gradeSection : "";
  const parsed = parseGradeSection(raw);
  const studentGrade = normalizeAudienceValue(parsed.grade);
  const studentSection = normalizeAudienceValue(parsed.section);
  const full = normalizeAudienceValue(raw);
  const wantGrade = normalizeAudienceValue(audience.grade);
  const wantSection = normalizeAudienceValue(audience.section);

  if (audience.type === "grade") {
    return !!wantGrade && (studentGrade === wantGrade || full === wantGrade);
  }
  if (audience.type === "section") {
    if (wantGrade && wantSection) {
      return studentGrade === wantGrade && studentSection === wantSection;
    }
    if (wantSection) {
      return studentSection === wantSection || full === wantSection;
    }
    return !!wantGrade && studentGrade === wantGrade;
  }
  return false;
}

export function filterPostsForStudents(posts, students) {
  const children = Array.isArray(students) ? students : [];
  return (Array.isArray(posts) ? posts : []).filter((post) => (
    children.some((student) => studentMatchesAudience(student, post && post.audience))
  ));
}

function readLastSeen(storage) {
  try {
    const raw = storage.getItem(LAST_SEEN_STORAGE_KEY);
    const parsed = parseInt(raw || "0", 10);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
  } catch {
    return 0;
  }
}

export function countUnreadPosts(posts, lastSeen) {
  const seen = Number.isFinite(lastSeen) ? lastSeen : 0;
  return (Array.isArray(posts) ? posts : []).filter((post) => (
    timestampMillis(post && post.createdAt) > seen
  )).length;
}

function renderUnreadBadge(badgeEl, unread) {
  if (!badgeEl) return;
  if (unread > 0) {
    badgeEl.textContent = unread > 99 ? "99+" : String(unread);
    badgeEl.hidden = false;
  } else {
    badgeEl.textContent = "";
    badgeEl.hidden = true;
  }
}

function formatPostDate(timestamp) {
  const millis = timestampMillis(timestamp);
  if (!millis) return "";
  return new Date(millis).toLocaleString("en-PH", {
    timeZone: "Asia/Manila",
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
    hour12: true
  });
}

function renderPosts(posts, listEl, emptyEl) {
  if (listEl) listEl.replaceChildren();
  if (!posts.length) {
    if (emptyEl) {
      emptyEl.textContent = "No announcements for your children yet.";
      emptyEl.hidden = false;
    }
    return;
  }
  if (emptyEl) emptyEl.hidden = true;
  if (!listEl) return;

  for (const post of posts) {
    const card = document.createElement("article");
    card.className = "card parent-post-item";

    const title = document.createElement("h3");
    title.className = "parent-post-title";
    title.textContent = post.title || "School announcement";
    card.appendChild(title);

    const body = document.createElement("p");
    body.className = "parent-post-body";
    body.textContent = post.body || "";
    card.appendChild(body);

    const time = document.createElement("p");
    time.className = "parent-post-time";
    time.textContent = formatPostDate(post.createdAt);
    card.appendChild(time);

    listEl.appendChild(card);
  }
}

export async function loadFamilyPosts({
  db,
  students,
  listEl,
  emptyEl,
  badgeEl,
  storage = window.localStorage
}) {
  const postsQuery = query(
    collection(db, "posts"),
    orderBy("createdAt", "desc"),
    limit(POSTS_LIMIT)
  );
  const snapshot = await getDocs(postsQuery);
  const allPosts = snapshot.docs.map((docSnap) => ({ id: docSnap.id, ...docSnap.data() }));
  const visible = filterPostsForStudents(allPosts, students)
    .sort((a, b) => timestampMillis(b.createdAt) - timestampMillis(a.createdAt))
    .slice(0, POSTS_LIMIT);

  const lastSeen = readLastSeen(storage);
  const unread = countUnreadPosts(visible, lastSeen);
  renderPosts(visible, listEl, emptyEl);
  renderUnreadBadge(badgeEl, unread);
  return { posts: visible, unread };
}

export function markFamilyPostsSeen({ badgeEl, storage = window.localStorage, now = Date.now() }) {
  try {
    storage.setItem(LAST_SEEN_STORAGE_KEY, String(now));
  } catch {
    // Storage may be unavailable in privacy mode; the badge still clears.
  }
  renderUnreadBadge(badgeEl, 0);
}
