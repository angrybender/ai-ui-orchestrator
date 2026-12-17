const { chromium } = require('playwright');
const { expect } = require('playwright/test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const readline = require('node:readline');
const path = require('node:path');
const fs = require('node:fs');

(async () => {
  const root = path.resolve(__dirname, '..');
  const server = spawn(path.join(root, 'dev-venv/bin/python'), ['-B', '-u', path.join(__dirname, 'agent_cancel_server.py'), '--mode', 'reconnect-timeout'], {
    cwd: root, stdio: ['pipe', 'pipe', 'pipe']
  });
  let browser, info, serverLog = '';
  server.stderr.on('data', data => { serverLog += data; });
  try {
    info = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(serverLog || 'Fixture startup timed out')), 15000);
      readline.createInterface({ input: server.stdout }).once('line', line => {
        clearTimeout(timer);
        try { resolve(JSON.parse(line)); } catch (error) { reject(error); }
      });
      server.once('error', error => { clearTimeout(timer); reject(error); });
      server.once('exit', code => { clearTimeout(timer); reject(new Error(`Fixture exited ${code}: ${serverLog}`)); });
    });
    browser = await chromium.launch();
    const page = await browser.newPage({ viewport: { width: 1459, height: 1000 } });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
    const state = async () => (await page.request.get(info.url + '/fixture-state')).json();
    await page.goto(info.url + '/tasks/CANCEL-1', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('#task-status')).toHaveAttribute('data-value', 'IN PROGRESS');
    const warning = page.locator('.chat-message-body').filter({ hasText: 'Warning: Reconnecting... 1/5' });
    await expect(warning).toBeVisible({ timeout: 10000 });
    assert.equal(await warning.evaluate(node => node.style.whiteSpace), 'pre-wrap');
    if (process.env.RECONNECT_SCREENSHOTS) {
      await page.screenshot({ path: process.env.RECONNECT_SCREENSHOTS + '-running.png', fullPage: true });
    }
    await expect.poll(async () => (await state()).worker_alive, { timeout: 15000 }).toBe(false);
    const stopped = await state();
    assert.equal(stopped.status, 'WAIT');
    assert.equal(stopped.state, 'FAILED');
    assert.equal(stopped.stop_reason, null);
    assert.equal(stopped.confirmed, true);
    assert.equal(stopped.uncertain, false);
    assert.equal(stopped.cancel_received, true);
    assert.equal(stopped.ssh_closed, true);
    assert.equal(stopped.agent_alive, false);
    await expect(page.locator('#task-status')).toHaveAttribute('data-value', 'WAIT');
    await expect(page.locator('.chat-message-body').filter({ hasText: 'ACP reconnect timed out after 5 seconds.' })).toBeVisible();
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(warning).toBeVisible();
    await expect(page.locator('.chat-message-body').filter({ hasText: 'ACP reconnect timed out after 5 seconds.' })).toBeVisible();
    await page.setViewportSize({ width: 375, height: 950 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    if (process.env.RECONNECT_SCREENSHOTS) {
      await page.screenshot({ path: process.env.RECONNECT_SCREENSHOTS + '-mobile.png', fullPage: true });
    }
    assert.deepEqual(errors, []);
    console.log('PASS: live AIR warning appears during IN PROGRESS; reconnect timeout cancels, cleans up and persists WAIT diagnostics after reload.');
  } finally {
    if (browser) await browser.close();
    if (serverLog) console.error(serverLog);
    if (server.exitCode === null && server.signalCode === null) {
      const exited = new Promise(resolve => server.once('exit', resolve));
      server.stdin.end('\n');
      const timer = setTimeout(() => server.kill('SIGKILL'), 10000);
      await exited;
      clearTimeout(timer);
    }
    if (info) assert.equal(fs.existsSync(info.directory), false);
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
