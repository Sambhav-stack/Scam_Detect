// content.js
// Runs on every page. Waits for a message from the popup, then reads
// whatever is visible on the current page (no scraping of other sites here).

function findLinks(keyword) {
  const links = Array.from(document.querySelectorAll("a[href]"));
  return links
    .map((a) => a.href)
    .filter((href) => href.toLowerCase().includes(keyword));
}

const SOCIAL_PLATFORMS = [
  "instagram.com",
  "twitter.com",
  "x.com",
  "youtube.com",
  "linkedin.com",
  "facebook.com",
  "tiktok.com",
];

function detectCurrentPlatform(hostname) {
  return SOCIAL_PLATFORMS.find((p) => hostname.includes(p)) || null;
}

// Pull a follower/subscriber count out of the raw page text.
// Works loosely across platforms since they all render this as plain text
// somewhere near the top of a profile (e.g. "1.2M followers").
function extractFollowerCount(rawText) {
  const match = rawText.match(/([\d.,]+\s?[kmb]?)\s*(followers|subscribers)/i);
  return match ? match[0] : null;
}

// "Verified" badges are almost always an icon with an aria-label, regardless
// of platform-specific class names (which change constantly and aren't
// reliable to target).
function hasVerifiedBadge() {
  return !!document.querySelector('[aria-label*="Verified" i]');
}

function scanSocialProfile(platform) {
  const rawText = document.body.innerText;
  const followerText = extractFollowerCount(rawText);
  const verified = hasVerifiedBadge();

  // Bio links often point to the sponsor's *actual* website (linktree,
  // their own domain, etc.) — that's the thing worth running the full
  // website scan on, not instagram.com/youtube.com itself.
  const bioLinks = Array.from(document.querySelectorAll("a[href]"))
    .map((a) => a.href)
    .filter(
      (href) =>
        href.startsWith("http") &&
        !SOCIAL_PLATFORMS.some((p) => href.includes(p)) &&
        !href.includes("l.instagram.com")
    );

  return {
    mode: "social",
    platform,
    url: window.location.href,
    followerText,
    verified,
    externalBioLink: bioLinks[0] || null,
  };
}

function scanWebsite() {
  const bodyText = document.body.innerText.toLowerCase();

  const socialLinksFound = {};
  SOCIAL_PLATFORMS.forEach((platform) => {
    const links = findLinks(platform);
    if (links.length > 0) socialLinksFound[platform] = links[0];
  });

  const hasPrivacyPolicy = findLinks("privacy").length > 0;
  const hasTerms = findLinks("terms").length > 0 || findLinks("tos").length > 0;

  const redFlagPhrases = [
    "guaranteed income",
    "get rich quick",
    "act now",
    "limited time offer",
    "no refunds",
    "all sales are final",
    "wire transfer only",
    "crypto payment only",
    "not responsible for any damages",
    "risk free",
    "double your money",
  ];
  const redFlagsFound = redFlagPhrases.filter((phrase) => bodyText.includes(phrase));

  const hasEmail = /[\w.+-]+@[\w-]+\.[\w.-]+/.test(bodyText);
  const hasPhone = /\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}/.test(bodyText);

  return {
    mode: "website",
    url: window.location.href,
    domain: window.location.hostname.replace(/^www\./, ""),
    isHttps: window.location.protocol === "https:",
    socialLinksFound,
    hasPrivacyPolicy,
    hasTerms,
    redFlagsFound,
    hasContactInfo: hasEmail || hasPhone,
  };
}

// Picks the right scan depending on whether we're on a known social
// platform (profile page) or an ordinary website.
function scanPage() {
  const platform = detectCurrentPlatform(window.location.hostname);
  return platform ? scanSocialProfile(platform) : scanWebsite();
}

// Listen for the popup asking us to scan
chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (request.action === "scanPage") {
    sendResponse(scanPage());
  }
  return true; // keep the message channel open
});
