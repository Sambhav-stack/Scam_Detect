// popup.js

const MARK_BY_TYPE = { good: "\u2713", bad: "\u2715", neutral: "\u2013" }; // ✓ ✕ –

const scanBtn = document.getElementById("scanBtn");
const pageTitleEl = document.getElementById("pageTitle");
const urlEl = document.getElementById("url");

const statusEl = document.getElementById("status");
const resultsEl = document.getElementById("results");
const errorEl = document.getElementById("error");
const errorMessageEl = document.getElementById("errorMessage");

const scoreValueEl = document.getElementById("scoreValue");
const flaggedEl = document.getElementById("flagged");
const riskLevelEl = document.getElementById("riskLevel");
const signalCoverageEl = document.getElementById("signalCoverage");

const domainCard = document.getElementById("domainCard");
const domainAgeEl = document.getElementById("domainAge");
const creationDateEl = document.getElementById("creationDate");

const sslCard = document.getElementById("sslCard");
const sslValidEl = document.getElementById("sslValid");
const sslIssuerEl = document.getElementById("sslIssuer");
const sslExpiryEl = document.getElementById("sslExpiry");

const socialCard = document.getElementById("socialCard");
const followerCountEl = document.getElementById("followerCount");
const verifiedBadgeEl = document.getElementById("verifiedBadge");
const bioLinkEl = document.getElementById("bioLink");

const reasonsEl = document.getElementById("reasons");
const reviewTextEl = document.getElementById("reviewText");
const retryButton = document.getElementById("retryButton");

function showLoading() {
  statusEl.classList.remove("hidden");
  resultsEl.classList.add("hidden");
  errorEl.classList.add("hidden");
}

function showResults() {
  statusEl.classList.add("hidden");
  resultsEl.classList.remove("hidden");
  errorEl.classList.add("hidden");
}

function showError(message) {
  statusEl.classList.add("hidden");
  resultsEl.classList.add("hidden");
  errorEl.classList.remove("hidden");
  errorMessageEl.textContent = message;
}

function setBadge(el, text, className) {
  el.textContent = text;
  el.className = `badge ${className}`;
}

function formatDomainAge(days) {
  if (days == null) return "Unknown";
  const years = Math.floor(days / 365);
  if (years > 0) return `${years} year${years === 1 ? "" : "s"}`;
  return `${days} days`;
}

function renderReasons(notes) {
  reasonsEl.innerHTML = "";
  notes.forEach(({ text, type }) => {
    const li = document.createElement("li");
    const mark = document.createElement("span");
    mark.className = `mark ${type}`;
    mark.textContent = MARK_BY_TYPE[type] || "\u2013";
    const span = document.createElement("span");
    span.textContent = text;
    li.appendChild(mark);
    li.appendChild(span);
    reasonsEl.appendChild(li);
  });
}

async function runScan() {
  showLoading();

  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });

    chrome.tabs.sendMessage(tab.id, { action: "scanPage" }, (pageData) => {
      if (chrome.runtime.lastError || !pageData) {
        showError(
          "Couldn't scan this page. Try a normal website tab (not chrome:// or an extension page)."
        );
        return;
      }

      urlEl.textContent = pageData.url;
      pageTitleEl.textContent =
        pageData.mode === "social" ? `${pageData.platform} profile` : pageData.domain;

      chrome.runtime.sendMessage({ action: "runFullScan", pageData }, (result) => {
        if (chrome.runtime.lastError || !result || result.error) {
          showError((result && result.error) || "Scan failed. Check your connection and retry.");
          return;
        }

        scoreValueEl.textContent = result.score;

        setBadge(flaggedEl, result.flagged ? "Yes" : "No", result.flagged ? "danger" : "safe");
        setBadge(riskLevelEl, result.riskLevel, `risk-${result.riskLevel.toLowerCase()}`);
        signalCoverageEl.textContent = `${result.signalCoveragePct}%`;

        reviewTextEl.textContent = result.review;
        renderReasons(result.notes);

        // Website-only cards
        if (result.mode === "website") {
          domainCard.classList.remove("hidden");
          sslCard.classList.remove("hidden");
          socialCard.classList.add("hidden");

          if (result.domainIntel) {
            domainAgeEl.textContent = formatDomainAge(result.domainIntel.ageInDays);
            creationDateEl.textContent = new Date(
              result.domainIntel.registeredDate
            ).toLocaleDateString();
          } else {
            domainAgeEl.textContent = "Unknown";
            creationDateEl.textContent = "Unknown";
          }

          if (result.ssl) {
            sslValidEl.textContent = result.ssl.valid ? "Valid ✅" : "Invalid ❌";
            sslIssuerEl.textContent = result.ssl.issuer || "Unknown";
            sslExpiryEl.textContent =
              result.ssl.daysUntilExpiry != null ? `${result.ssl.daysUntilExpiry} days` : "Unknown";
          } else {
            sslValidEl.textContent = "Unknown";
            sslIssuerEl.textContent = "Unknown";
            sslExpiryEl.textContent = "Unknown";
          }
        } else {
          // Social-only card
          domainCard.classList.add("hidden");
          sslCard.classList.add("hidden");
          socialCard.classList.remove("hidden");

          followerCountEl.textContent = result.social?.followerText || "Not detected";
          verifiedBadgeEl.textContent = result.social?.verified ? "Yes ✅" : "No";
          bioLinkEl.textContent = result.social?.externalBioLink || "None";
        }

        showResults();
      });
    });
  } catch (err) {
    showError(err.message || "Scan failed.");
  }
}

scanBtn.addEventListener("click", runScan);
retryButton.addEventListener("click", runScan);
