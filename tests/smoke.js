const results = document.getElementById("results");
const summary = document.getElementById("summary");
let passed = 0;
let failed = 0;

function record(name, success, detail = "") {
  const item = document.createElement("li");
  item.dataset.result = success ? "pass" : "fail";
  item.textContent = `${success ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`;
  results.append(item);
  if (success) passed += 1;
  else failed += 1;
}

async function loadFrame(frame) {
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Planner page did not load.")), 10000);
    frame.addEventListener("load", () => {
      clearTimeout(timer);
      resolve();
    }, { once: true });
    frame.addEventListener("error", () => {
      clearTimeout(timer);
      reject(new Error("Planner iframe failed to load."));
    }, { once: true });
  });
}

async function run() {
  const storageKey = "principled_planner_v2";
  const existing = localStorage.getItem(storageKey);
  const frame = document.createElement("iframe");
  frame.style.cssText = "width:390px;height:844px;border:0;display:block";
  try {
    const auth = await import("../auth.js");
    let resendRequest = null;
    const mockClient = {
      auth: {
        resend: async (request) => {
          resendRequest = request;
          return { data: {}, error: null };
        }
      }
    };
    const emailRedirectTo = location.href;
    await auth.resendSignupConfirmation(mockClient, "smoke@example.test", emailRedirectTo);
    record("Confirmation resend uses signup mode, the existing email field value, and the current redirect URL",
      Boolean(resendRequest &&
        resendRequest.type === "signup" &&
        resendRequest.email === "smoke@example.test" &&
        resendRequest.options.emailRedirectTo === emailRedirectTo &&
        Object.keys(resendRequest).sort().join(",") === "email,options,type" &&
        Object.keys(resendRequest.options).join(",") === "emailRedirectTo"));
    record("Unconfirmed email sign-in errors are recognized",
      auth.isEmailNotConfirmedError({ code: "email_not_confirmed", message: "Email not confirmed" }));
    const rateLimitError = auth.formatConfirmationResendError({
      code: "over_email_send_rate_limit",
      message: "Email rate limit exceeded",
      status: 429
    });
    record("Confirmation resend rate limits are explained",
      rateLimitError.includes("rate-limiting") && rateLimitError.includes("Email rate limit exceeded"));
    record("Other Supabase resend errors are surfaced",
      auth.formatConfirmationResendError({ message: "Invalid email", status: 400 }).includes("Invalid email"));

    localStorage.removeItem(storageKey);
    frame.src = `../index.html?smoke=${Date.now()}`;
    document.body.append(frame);
    await loadFrame(frame);
    const page = frame.contentDocument;
    const view = frame.contentWindow;
    const cloudConfig = view.PLANNER_CONFIG || {};
    const hasCloudConfig =
      /^https:\/\/[a-z0-9-]+\.supabase\.co\/?$/i.test(String(cloudConfig.supabaseUrl || "")) &&
      String(cloudConfig.supabaseAnonKey || "").length > 20 &&
      !String(cloudConfig.supabaseAnonKey).includes("YOUR-SUPABASE");
    page.querySelector('[data-action="open-account"]').click();
    const accountDialog = page.querySelector("#account-dialog");
    if (accountDialog.textContent.includes("Signed in as")) {
      throw new Error("Sign out before running smoke checks; they modify local planner data.");
    }
    const accountSubmit = accountDialog.querySelector("#account-form [type='submit']");
    const cloudConfigRecognized = accountSubmit &&
      (hasCloudConfig ? !accountSubmit.disabled :
        accountSubmit.disabled && page.querySelector("#cloud-status").textContent.includes("Local-only"));
    accountDialog.close();
    record("Planner loads and reflects local-only or configured Supabase mode",
      Boolean(page.querySelector("#decision-check") && cloudConfigRecognized));
    const intro = page.querySelector(".planner-intro");
    const primaryColumn = page.querySelector(".primary-column");
    const optionalTools = page.querySelector(".optional-tools");
    const plannerLeads = primaryColumn && optionalTools &&
      (primaryColumn.compareDocumentPosition(optionalTools) & view.Node.DOCUMENT_POSITION_FOLLOWING) &&
      primaryColumn.getBoundingClientRect().top < optionalTools.getBoundingClientRect().top;
    record("Intro describes simple planning and optional capabilities",
      Boolean(intro && intro.textContent.toLowerCase().includes("principles") &&
      intro.textContent.toLowerCase().includes("longer-range views") &&
      intro.textContent.toLowerCase().includes("cited web research when configured") &&
      intro.textContent.toLowerCase().includes("sync") &&
      intro.textContent.toLowerCase().includes("sharing")));
    record("Phone layout leads with the day planner and avoids horizontal overflow",
      view.innerWidth === 390 && plannerLeads &&
        view.document.documentElement.scrollWidth <= view.innerWidth);
    frame.style.width = "1024px";
    await new Promise((resolve) => view.requestAnimationFrame(() => view.requestAnimationFrame(resolve)));
    record("Desktop layout keeps the day planner ahead of optional tools",
      view.innerWidth >= 821 &&
        primaryColumn.getBoundingClientRect().top < optionalTools.getBoundingClientRect().top &&
        view.document.documentElement.scrollWidth <= view.innerWidth);
    frame.style.width = "390px";
    await new Promise((resolve) => view.requestAnimationFrame(resolve));
    optionalTools.open = true;
    record("Archive remains available inside the optional tools",
      Boolean(optionalTools.querySelector('[data-action="open-archive"]')));

    const reviewMode = page.querySelector("#check-mode");
    record("Decision Check defaults to the offline local heuristic",
      Boolean(reviewMode && reviewMode.value === "local" &&
        page.querySelector("#check-form [type='submit']").textContent.includes("Check locally")));
    reviewMode.value = "research";
    reviewMode.dispatchEvent(new view.Event("change", { bubbles: true }));
    const liveModePanel = page.querySelector("#decision-check");
    const researchBlockMessage = hasCloudConfig
      ? "Sign in to a configured Supabase account"
      : "needs a configured Supabase project";
    record("Live research is explicit and never silently falls back while unconfigured or signed out",
      Boolean(liveModePanel.querySelector("#check-form [type='submit']").disabled &&
        liveModePanel.textContent.includes(researchBlockMessage) &&
        liveModePanel.querySelector(".verdict-top .eyebrow").textContent === "Local heuristic"));
    record("Expanded Decision Check fits the phone viewport",
      view.innerWidth === 390 &&
        liveModePanel.getBoundingClientRect().width <= view.innerWidth &&
        view.document.documentElement.scrollWidth <= view.innerWidth);
    page.querySelector("#check-mode").value = "local";
    page.querySelector("#check-mode").dispatchEvent(new view.Event("change", { bubbles: true }));

    const eventInput = page.querySelector('[data-hour="08:00"]');
    eventInput.value = "Smoke-test appointment";
    eventInput.dispatchEvent(new view.Event("input", { bubbles: true }));
    const taskInput = page.querySelector("#todo-input");
    taskInput.value = "Smoke-test task";
    page.querySelector("#todo-form").dispatchEvent(new view.Event("submit", { bubbles: true, cancelable: true }));
    const subject = page.querySelector("[data-check-subject]");
    subject.value = "Local Credit Union";
    subject.dispatchEvent(new view.Event("input", { bubbles: true }));
    page.querySelector("#check-form").dispatchEvent(new view.Event("submit", { bubbles: true, cancelable: true }));
    page.querySelector('[data-action="log-check"]').click();
    record("Optional tools stay open while Decision Check data updates",
      page.querySelector(".optional-tools").open);

    record("Decision Check returns a labeled local heuristic",
      page.querySelector("#decision-check").textContent.includes("Aligned") &&
      page.querySelector("#decision-check").textContent.includes("not a factual finding") &&
      page.querySelector("#decision-check .review-origin").textContent.includes("not current research"));

    const saved = JSON.parse(localStorage.getItem(storageKey) || "{}");
    const day = saved.pages && saved.pages[saved.currentDate];
    record("Calendar event, task, and Decision Check save locally with local provenance",
      Boolean(day && day.blocks["08:00"] === "Smoke-test appointment" &&
        day.todos.some((task) => task.text === "Smoke-test task") &&
        day.checkPane.loggedChecks.some((check) => check.subject === "Local Credit Union" &&
          check.reviewMode === "local" && check.sources.length === 0)));
    day.checkPane.loggedChecks.push({
      id: "smoke-research-review",
      kind: "Company / product",
      subject: "Research fixture",
      verdict: "Mixed / Watch",
      notes: "Assessment: Mixed / Watch\nA cited fixture summary [1].",
      reviewMode: "research",
      retrievedAt: "2026-01-15T12:30:00.000Z",
      sources: [{
        id: 1,
        title: "Fixture source",
        url: "https://example.com/research-fixture",
        snippet: "Synthetic fixture used only to check source rendering.",
        date: "2026-01-14",
        lastUpdated: "2026-01-15"
      }],
      reviewSubject: "Research fixture",
      reviewTab: "product",
      archivedDate: saved.currentDate,
      savedAt: "2026-01-15T12:31:00.000Z"
    });
    localStorage.setItem(storageKey, JSON.stringify(saved));

    const reload = loadFrame(frame);
    view.location.reload();
    await reload;
    const reloadedDocument = frame.contentDocument;
    const reloadHasTask = reloadedDocument.body.textContent.includes("Smoke-test task");
    const reloadEvent = reloadedDocument.querySelector('[data-hour="08:00"]').value;
    record("Planner entries survive a page reload",
      reloadHasTask && reloadEvent === "Smoke-test appointment",
      `task=${reloadHasTask}; event=${reloadEvent || "(empty)"}`);

    reloadedDocument.querySelector(".optional-tools").open = true;
    reloadedDocument.querySelector('[data-action="open-archive"]').click();
    const archive = reloadedDocument.querySelector("#archive-dialog");
    record("Archived live reviews retain retrieval time and accessible source links",
      archive.open &&
        archive.textContent.includes("AI-assisted web research") &&
        archive.textContent.includes("Fixture source") &&
        archive.querySelector('a[href="https://example.com/research-fixture"][rel="noopener noreferrer"]'));
    const archivedCitation = archive.querySelector(".source-citation");
    if (archivedCitation) archivedCitation.click();
    record("Archived inline citations open their source list",
      Boolean(archivedCitation && archive.querySelector(".source-details").open));
    archive.close();

    frame.contentDocument.querySelector('[data-action="open-share"]').click();
    const share = frame.contentDocument.querySelector("#share-dialog");
    record("Selected-item sharing labels local and sourced reviews distinctly",
      share.textContent.includes("Local heuristic · not current research") &&
        share.textContent.includes("AI-assisted web research · retrieved"));
    record("Sharing stays unavailable until a configured account is signed in",
      share.open && share.textContent.includes("Sign in to a configured Supabase project") &&
      share.querySelector("#invite-form button").disabled &&
      share.querySelector('[data-action="create-public"]').disabled);

    const manifestResponse = await fetch("../manifest.json");
    const manifest = await manifestResponse.json();
    const pngIcons = manifest.icons.filter((icon) => icon.type === "image/png");
    let iconsValid = manifestResponse.ok && pngIcons.some((icon) => icon.sizes === "192x192") &&
      pngIcons.some((icon) => icon.sizes === "512x512");
    for (const icon of pngIcons) {
      const response = await fetch(`../${icon.src.replace("./", "")}`);
      if (!response.ok) iconsValid = false;
      else {
        const image = await createImageBitmap(await response.blob());
        const expected = Number(icon.sizes.split("x")[0]);
        if (image.width !== expected || image.height !== expected) iconsValid = false;
        image.close();
      }
    }
    record("Manifest and install icons are present at 192px and 512px", iconsValid);

    const indexHtml = await (await fetch("../index.html")).text();
    record("App shell has no Tailwind or hosted font dependency",
      !indexHtml.includes("cdn.tailwindcss.com") && !indexHtml.includes("fonts.googleapis.com"));

    const appSource = await (await fetch("../app.js")).text();
    record("Provider credentials stay out of browser code and no blank-key Gemini request remains",
      !appSource.includes("generativelanguage.googleapis.com") &&
      !appSource.includes("PERPLEXITY_API_KEY") &&
      !/apiKey\s*=\s*["']\s*["']/.test(appSource));

    const researchFunction = await (await fetch("../supabase/functions/decision-research/index.ts")).text();
    record("Live research function authenticates users and requires validated web citations",
      researchFunction.includes("/auth/v1/user") &&
        researchFunction.includes("email_confirmed_at") &&
        researchFunction.includes("https://api.perplexity.ai/v1/agent") &&
        researchFunction.includes("citationsAreValid") &&
        researchFunction.includes("PERPLEXITY_API_KEY"));

    const migration = await (await fetch("../supabase/migrations/202612200001_planner_sharing.sql")).text();
    record("Sharing migration defines RLS and a scoped public-read RPC",
      ["planner_data", "calendar_members", "shared_invites", "public_share_links"]
        .every((table) => migration.includes(`alter table public.${table} enable row level security`)) &&
      migration.includes("public.get_public_share") &&
      migration.includes("grant execute on function public.get_public_share(text) to anon, authenticated"));
    const quotaMigration = await (await fetch("../supabase/migrations/202612200002_decision_research_quota.sql")).text();
    record("Live research has a private atomic daily account quota",
      quotaMigration.includes("alter table public.decision_research_usage enable row level security") &&
        quotaMigration.includes("request_count < 8") &&
        quotaMigration.includes("grant execute on function public.consume_decision_research_quota() to authenticated"));
    const inviteGrant = migration.match(/grant select \(([^)]*)\)\s+on public\.shared_invites/i);
    record("Invite token hashes are not selectable by app users",
      Boolean(inviteGrant && !inviteGrant[1].includes("token_hash")));
  } catch (error) {
    console.error(error);
    record("Smoke checks completed", false, error.message);
  } finally {
    frame.remove();
    if (existing === null) localStorage.removeItem(storageKey);
    else localStorage.setItem(storageKey, existing);
    summary.textContent = failed
      ? `${passed} passed, ${failed} failed.`
      : `${passed} checks passed.`;
    summary.classList.toggle("notice-warning", failed > 0);
  }
}

run();
