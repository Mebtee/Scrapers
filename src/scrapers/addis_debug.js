// wegagen_debug2.js
const { chromium } = require('playwright');
const fs = require('fs');

async function debug() {
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124.0.0.0 Safari/537.36',
  });
  const page = await context.newPage();

  // Capture all network calls
  const allRequests = [];
  page.on('response', async (res) => {
    const url = res.url();
    const ct  = res.headers()['content-type'] ?? '';
    if (!/\.(js|css|png|jpg|svg|woff|woff2|ico)(\?|$)/.test(url)) {
      const body = await res.text().catch(() => '');
      allRequests.push({ url, status: res.status(), ct, body: body.slice(0, 500) });
    }
  });

  console.log('Navigating...');
  try {
    await page.goto('https://www.wegagen.com/exchange-rate-cash-notes/', {
      waitUntil: 'networkidle', timeout: 60000,
    });
  } catch (e) {
    console.log('Nav warning:', e.message);
  }

  // Scroll multiple times
  for (let i = 0; i < 3; i++) {
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    await page.waitForTimeout(2000);
  }
  await page.waitForTimeout(3000);

  // Save full HTML + screenshot
  const html = await page.content();
  fs.writeFileSync('wegagen_debug.html', html);
  await page.screenshot({ path: 'wegagen_debug.png', fullPage: true });
  console.log(`HTML saved (${html.length} bytes), screenshot saved`);

  const result = await page.evaluate(() => {
    // 1. Visible page text
    const visibleText = document.body.innerText.slice(0, 3000);

    // 2. The tableContainer — check its computed style
    const container = document.querySelector('[class*="tableContainer"]');
    let containerInfo = null;
    if (container) {
      const style = window.getComputedStyle(container);
      containerInfo = {
        display:    style.display,
        visibility: style.visibility,
        opacity:    style.opacity,
        height:     style.height,
        overflow:   style.overflow,
        innerText:  container.innerText.trim().slice(0, 500),
        innerHTML:  container.innerHTML.replace(/\s+/g, ' ').slice(0, 500),
      };
    }

    // 3. All elements with rate numbers
    const rateNums = [];
    document.querySelectorAll('*').forEach(el => {
      if (el.children.length) return;
      const t = (el.innerText || '').trim();
      if (/^1[0-9]{2}\.[0-9]{2,}$/.test(t)) {
        rateNums.push({ tag: el.tagName, class: el.className, text: t });
      }
    });

    // 4. All tables
    const tables = [...document.querySelectorAll('table')].map(t => ({
      class: t.className,
      rows: t.rows.length,
      text: t.innerText.trim().slice(0, 300),
      display: window.getComputedStyle(t).display,
    }));

    // 5. Check for any React/Vue state that may hold rates
    const scripts = [...document.querySelectorAll('script:not([src])')].map(s => s.textContent.trim().slice(0, 200)).filter(s => /rate|buy|sell|usd/i.test(s));

    return { visibleText, containerInfo, rateNums, tables, scripts };
  });

  console.log('\n── Visible text ──\n', result.visibleText);
  console.log('\n── tableContainer computed style ──\n', result.containerInfo);
  console.log('\n── Rate numbers found ──', result.rateNums.length);
  result.rateNums.slice(0, 10).forEach(n => console.log(`  <${n.tag} class="${n.class}"> ${n.text}`));
  console.log('\n── Tables ──', result.tables.length);
  result.tables.forEach((t, i) => console.log(`[${i}] display=${t.display} rows=${t.rows}\n  ${t.text}\n`));
  console.log('\n── Inline scripts with rate data ──', result.scripts.length);
  result.scripts.forEach(s => console.log(' ', s));

  console.log('\n── All network responses ──', allRequests.length);
  allRequests.forEach(r => console.log(`  [${r.status}] ${r.url}\n  ${r.body.slice(0, 200)}\n`));

  await browser.close();
}

debug().catch(console.error);