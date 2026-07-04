// background.js
// Runs in the extension's background context (not on any webpage), so it
// can freely call external APIs without the page's CORS restrictions
// (host_permissions in manifest.json grant this).

// ---- Domain age (WHOIS-replacement, free & keyless) ------------------
async function getDomainAge(domain) {
  try {
    const res = await fetch(`https://rdap.org/domain/${domain}`);
    if (!res.ok) return null;
    const data = await res.json();
    const registrationEvent = (data.events || []).find(
      (e) => e.eventAction === "registration"
    );
    if (!registrationEvent) return null;

    const registeredDate = new Date(registrationEvent.eventDate);
    const ageInDays = (Date.now() - registeredDate.getTime()) / (1000 * 60 * 60 * 24);
    return { registeredDate: registeredDate.toISOString(), ageInDays };
  } catch (err) {
    console.error("RDAP lookup failed:", err);
    return null;
  }
}

// ---- SSL certificate check (free & keyless, via certificate-transparency logs) ----
function parseIssuer(issuerDn) {
  if (!issuerDn) return null;
  const parts = issuerDn.split(/\n|,/).map((s) => s.trim());
  const org = parts.find((p) => p.startsWith("O="));
  if (org) return org.slice(2);
  const cn = parts.find((p) => p.startsWith("CN="));
  return cn ? cn.slice(3) : issuerDn;
}

async function getSslInfo(domain) {
  try {
    const res = await fetch(`https://crt.sh/?q=${encodeURIComponent(domain)}&output=json`);
    if (!res.ok) return null;
    const data = await res.json();
    if (!Array.isArray(data) || data.length === 0) return null;

    // Pick the certificate with the furthest-out expiry — the current one.
    let latest = data[0];
    for (const entry of data) {
      if (new Date(entry.not_after) > new Date(latest.not_after)) latest = entry;
    }

    const notAfter = new Date(latest.not_after);
    const daysUntilExpiry = Math.round((notAfter.getTime() - Date.now()) / (1000 * 60 * 60 * 24));

    return {
      valid: daysUntilExpiry > 0,
      issuer: parseIssuer(latest.issuer_name),
      daysUntilExpiry,
    };
  } catch (err) {
    console.error("crt.sh lookup failed:", err);
    return null;
  }
}

// ---- Follower-count parsing (social mode) -----------------------------
function parseFollowerCount(followerText) {
  if (!followerText) return null;
  const match = followerText.match(/([\d.,]+)\s?([kmb])?/i);
  if (!match) return null;
  let num = parseFloat(match[1].replace(/,/g, ""));
  const suffix = (match[2] || "").toLowerCase();
  if (suffix === "k") num *= 1_000;
  if (suffix === "m") num *= 1_000_000;
  if (suffix === "b") num *= 1_000_000_000;
  return num;
}

// A "note" is { text, type } where type is 'good' | 'bad' | 'neutral'.
function note(text, type) {
  return { text, type };
}

// ---- Scoring: social profile -------------------------------------------
function scoreSocialProfile(pageData) {
  let score = 40; // neutral baseline — fewer signals available than a full website scan
  const notes = [];
  let signalsKnown = 3; // platform, verified, bio-link presence are always determinable
  const signalsTotal = 4;

  notes.push(
    note(
      `Scanned a ${pageData.platform} profile directly — domain-age/SSL checks don't apply here since that's ${pageData.platform}'s domain, not the sponsor's own.`,
      "neutral"
    )
  );

  const followerCount = parseFollowerCount(pageData.followerText);
  if (followerCount != null) {
    signalsKnown += 1;
    if (followerCount > 100_000) {
      score += 20;
      notes.push(note(`Large following detected (${pageData.followerText}).`, "good"));
    } else if (followerCount > 10_000) {
      score += 10;
      notes.push(note(`Moderate following detected (${pageData.followerText}).`, "neutral"));
    } else {
      notes.push(note(`Small following detected (${pageData.followerText}).`, "neutral"));
    }
  } else {
    notes.push(note("Could not detect a follower/subscriber count on this page.", "neutral"));
  }

  if (pageData.verified) {
    score += 20;
    notes.push(note("Platform-verified badge detected — a real trust signal.", "good"));
  } else {
    notes.push(
      note(
        "No verified badge detected (many legitimate accounts aren't verified, so this alone isn't damning).",
        "neutral"
      )
    );
  }

  if (pageData.externalBioLink) {
    score += 10;
    notes.push(
      note(
        `Found a link to an external site in the bio (${pageData.externalBioLink}) — scan that page directly for a fuller website credibility check.`,
        "good"
      )
    );
  } else {
    notes.push(note("No external website linked in bio.", "neutral"));
  }

  score = Math.max(0, Math.min(100, Math.round(score)));
  return {
    score,
    notes,
    signalCoverage: signalsKnown / signalsTotal,
    social: {
      followerText: pageData.followerText,
      verified: pageData.verified,
      externalBioLink: pageData.externalBioLink,
    },
  };
}

// ---- Scoring: website ----------------------------------------------------
function scoreResult(pageData, domainAge, sslInfo) {
  let score = 0;
  const notes = [];
  let signalsKnown = 5; // https, privacy, terms, social-links, contact-info are always determinable
  const signalsTotal = 7; // + domain age + ssl, which can fail to resolve

  // HTTPS
  if (pageData.isHttps) {
    score += 10;
    notes.push(note("Site uses HTTPS.", "good"));
  } else {
    notes.push(note("Site does not use HTTPS — unusual for a legitimate business.", "bad"));
  }

  // Domain age
  if (domainAge && domainAge.ageInDays != null) {
    signalsKnown += 1;
    const years = domainAge.ageInDays / 365;
    if (years > 2) {
      score += 20;
      notes.push(note(`Domain registered ${years.toFixed(1)} years ago — established.`, "good"));
    } else if (years > 0.5) {
      score += 12;
      notes.push(
        note(`Domain is about ${Math.round(years * 12)} months old — moderately new.`, "neutral")
      );
    } else {
      notes.push(
        note(
          `Domain registered only ${Math.round(domainAge.ageInDays)} days ago — common with short-lived or scam sites.`,
          "bad"
        )
      );
    }
  } else {
    score += 8; // neutral, unknown
    notes.push(note("Could not determine domain age.", "neutral"));
  }

  // SSL certificate
  if (sslInfo) {
    signalsKnown += 1;
    if (sslInfo.valid) {
      score += 5;
      notes.push(
        note(
          `SSL certificate is valid (issued by ${sslInfo.issuer || "unknown issuer"}, expires in ${sslInfo.daysUntilExpiry} days).`,
          "good"
        )
      );
    } else {
      score -= 10;
      notes.push(note("SSL certificate appears expired or invalid.", "bad"));
    }
  } else {
    notes.push(note("Could not verify SSL certificate details.", "neutral"));
  }

  // Legal pages
  if (pageData.hasPrivacyPolicy) {
    score += 10;
    notes.push(note("Privacy policy link found.", "good"));
  } else {
    notes.push(note("No privacy policy link found.", "bad"));
  }

  if (pageData.hasTerms) {
    score += 5;
    notes.push(note("Terms & conditions link found.", "good"));
  } else {
    notes.push(note("No terms & conditions link found.", "bad"));
  }

  // Social presence
  const socialCount = Object.keys(pageData.socialLinksFound).length;
  score += Math.min(socialCount * 5, 15);
  if (socialCount === 0) {
    notes.push(note("No linked social media profiles found on the page.", "bad"));
  } else {
    notes.push(note(`${socialCount} linked social profile(s) found.`, "good"));
  }

  // Contact info
  if (pageData.hasContactInfo) {
    score += 10;
    notes.push(note("Visible contact info (email/phone) found.", "good"));
  } else {
    notes.push(note("No visible contact info (email/phone) found.", "bad"));
  }

  // Red-flag phrases
  const flagPenalty = Math.min(pageData.redFlagsFound.length * 8, 40);
  score -= flagPenalty;
  if (pageData.redFlagsFound.length > 0) {
    notes.push(
      note(
        `Found ${pageData.redFlagsFound.length} aggressive/red-flag phrase(s) on the page: "${pageData.redFlagsFound.join('", "')}".`,
        "bad"
      )
    );
  }

  score = Math.max(0, Math.min(100, Math.round(score)));
  return {
    score,
    notes,
    signalCoverage: signalsKnown / signalsTotal,
    domainIntel: domainAge
      ? { ageInDays: Math.round(domainAge.ageInDays), registeredDate: domainAge.registeredDate }
      : null,
    ssl: sslInfo,
  };
}

function buildReview(score) {
  if (score >= 75) {
    return "This looks like a fairly credible sponsor overall — the findings below back that up, but always read the actual contract terms yourself.";
  } else if (score >= 50) {
    return "Mixed signals here — some things check out, others don't. Worth a closer look before agreeing to anything.";
  }
  return "Several red flags turned up during this scan — proceed with real caution and consider digging further before accepting.";
}

function riskLevelFromScore(score) {
  if (score >= 75) return "LOW";
  if (score >= 50) return "MEDIUM";
  return "HIGH";
}

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (request.action === "runFullScan") {
    (async () => {
      const pageData = request.pageData;
      let outcome;

      if (pageData.mode === "social") {
        outcome = scoreSocialProfile(pageData);
      } else {
        const [domainAge, sslInfo] = await Promise.all([
          getDomainAge(pageData.domain),
          getSslInfo(pageData.domain),
        ]);
        outcome = scoreResult(pageData, domainAge, sslInfo);
      }

      sendResponse({
        mode: pageData.mode,
        url: pageData.url,
        domain: pageData.domain || null,
        platform: pageData.platform || null,
        score: outcome.score,
        notes: outcome.notes,
        review: buildReview(outcome.score),
        riskLevel: riskLevelFromScore(outcome.score),
        flagged: outcome.score < 40,
        signalCoveragePct: Math.round(outcome.signalCoverage * 100),
        domainIntel: outcome.domainIntel || null,
        ssl: outcome.ssl || null,
        social: outcome.social || null,
      });
    })().catch((err) => {
      sendResponse({ error: err.message || "Scan failed." });
    });
    return true; // keep the message channel open for the async response
  }
});
