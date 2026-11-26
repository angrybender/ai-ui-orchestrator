const { chromium } = require('playwright');
const { expect } = require('playwright/test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

(async () => {
  const browser = await chromium.launch();
  try {
    const root = path.resolve(__dirname, '..');
    const statuses = ['BACKLOG', 'OPEN', 'WAIT', 'IN PROGRESS', 'REVIEW', 'DONE', 'ARCHIVE'];
    const transitions = {
      BACKLOG: ['OPEN', 'ARCHIVE'],
      OPEN: ['BACKLOG'],
      WAIT: ['ARCHIVE'],
      'IN PROGRESS': ['BACKLOG'],
      REVIEW: ['OPEN', 'BACKLOG', 'DONE'],
      DONE: ['ARCHIVE'],
      ARCHIVE: []
    };
    const page = await browser.newPage({ viewport: { width: 1472, height: 701 } });
    const errors = [];
    const unexpected = [];
    const moves = [];
    let saveRequests = 0;
    let task;
    let tasks;
    let pendingMove = null;
    let holdMove = false;
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => {
      if (message.type() === 'error' && !message.text().includes('409 (Conflict)')) errors.push(message.text());
    });

    async function fulfillMove(route) {
      const body = route.request().postDataJSON();
      task = { ...task, status: body.status };
      tasks = body.status === 'ARCHIVE' ? [] : [task];
      await route.fulfill({ json: { tasks } });
    }

    await page.route('http://board.test/**', async route => {
      const request = route.request();
      const url = new URL(request.url());
      if (request.isNavigationRequest()) return route.fulfill({ contentType: 'text/html', body: '<html><body></body></html>' });
      if (request.method() === 'PATCH' && url.pathname.endsWith('/move')) {
        moves.push(request.postDataJSON());
        if (holdMove) {
          pendingMove = route;
          return;
        }
        return fulfillMove(route);
      }
      if (request.method() === 'PUT') {
        saveRequests++;
        return route.fulfill({ json: task });
      }
      if (url.pathname === '/api/board/tasks/next-id') return route.fulfill({ json: { task_id: 'TEST-NEW' } });
      if (url.pathname === '/api/board/tasks/TEST-1/chat') return route.fulfill({ json: {
        status: task.status,
        can_clear_context: false,
        messages: [
          { id: 1, run_id: 'run-1', role: 'agent', text: 'Latest agent response', updated_at: '2026-11-26 10:30' },
          { id: 2, run_id: 'run-1', role: 'user', text: 'User comment', updated_at: '2026-11-26 10:32' }
        ]
      } });
      if (url.pathname === '/api/board/tasks') return route.fulfill({ json: { tasks } });
      if (url.pathname === '/api/archive/tasks/TEST-1') return route.fulfill({ json: task });
      unexpected.push(`${request.method()} ${url.pathname}`);
      return route.abort();
    });

    async function open(status, standalone) {
      task = { task_id: 'TEST-1', title: 'Saved title', description: 'Saved description', status, attachments: [] };
      tasks = status === 'ARCHIVE' ? [] : [task];
      moves.length = 0;
      saveRequests = 0;
      holdMove = false;
      pendingMove = null;
      await page.goto(`http://board.test/${standalone ? 'tasks/TEST-1' : ''}`);
      let html = fs.readFileSync(path.join(root, 'templates', standalone ? 'task.html' : 'index.html'), 'utf8');
      const start = html.indexOf(standalone ? '<section class="task-page-editor"' : '<div class="modal-backdrop"');
      html = html.slice(start, html.indexOf('{% endblock %}', start));
      html = html.replace(/{% if task.status == "ARCHIVE" %}([\s\S]*?){% else %}([\s\S]*?){% endif %}/g,
        (_, archived, active) => status === 'ARCHIVE' ? archived : active).replace(/{{ task.task_id }}/g, 'TEST-1');
      const board = standalone ? '' : `<button class="button primary" id="new-task-button">New task</button><section class="board" id="board">${statuses.slice(0, -1).map(value => `<section class="board-column" data-status="${value}"><header class="column-header"><h2>${value}</h2><span class="column-count">0</span></header><div class="task-list" data-status="${value}"></div></section>`).join('')}</section>`;
      await page.setContent(board + html);
      for (const file of ['app', 'board', 'spinner']) await page.addStyleTag({ path: path.join(root, `static/css/${file}.css`) });
      await page.evaluate(({ standalone, status }) => {
        window.messages = [];
        window.showToast = (text, options) => window.messages.push({ text, options });
        if (standalone) {
          window.openTaskId = 'TEST-1';
          window.openTaskStatus = status;
        }
      }, { standalone, status });
      for (const file of ['marked.umd', 'safe-markdown', 'task-chat', 'spinner', 'board']) await page.addScriptTag({ path: path.join(root, `static/js/${file}.js`) });
      await page.evaluate(() => document.dispatchEvent(new Event('DOMContentLoaded')));
      if (!standalone) await page.locator('.task-card[data-task-id="TEST-1"]').click();
      await expect(page.locator('#task-title')).toHaveValue('Saved title');
      await expect(page.locator('#task-status')).toHaveAttribute('data-value', status);
    }

    for (const standalone of [false, true]) {
      for (const status of statuses) {
        if (!standalone && status === 'ARCHIVE') continue;
        await open(status, standalone);
        const group = page.locator('#task-status');
        assert.equal(await page.locator('select#task-status').count(), 0);
        assert.deepEqual(await group.locator('button').allTextContents(), statuses);
        assert.equal(await group.getAttribute('role'), 'group');
        for (const value of statuses) {
          const button = group.locator(`button[data-status="${value}"]`);
          const active = value === status;
          const available = transitions[status].includes(value) && status !== 'ARCHIVE';
          await expect(button).toHaveAttribute('aria-pressed', String(active));
          if (active) {
            await expect(button).toBeDisabled();
            await expect(button).toHaveCSS('background-color', 'rgb(113, 97, 232)');
            await expect(button).toHaveCSS('color', 'rgb(255, 255, 255)');
          } else if (available) {
            await expect(button).toBeEnabled();
            await expect(button).toHaveCSS('background-color', 'rgb(255, 255, 255)');
          } else {
            await expect(button).toBeDisabled();
            await expect(button).toHaveCSS('color', 'rgb(133, 131, 151)');
            await expect(button).toHaveCSS('background-color', 'rgb(255, 255, 255)');
          }
        }
        for (const width of [1472, 700, 375, 320]) {
          await page.setViewportSize({ width, height: 701 });
          assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true,
            `Horizontal overflow: ${status}, standalone=${standalone}, width=${width}`);
          const groupSize = await group.evaluate(node => ({
            client: node.clientWidth,
            scroll: node.scrollWidth,
            columns: getComputedStyle(node).gridTemplateColumns,
            buttons: [...node.querySelectorAll('button')].map(button => ({ status: button.dataset.status, client: button.clientWidth, scroll: button.scrollWidth }))
          }));
          assert.ok(groupSize.scroll <= groupSize.client + 1,
            `Status group overflow: ${status}, standalone=${standalone}, width=${width}, ${JSON.stringify(groupSize)}`);
        }
        await page.setViewportSize({ width: 1472, height: 701 });
        if (process.env.TASK_STATUS_SCREENSHOT && status === 'REVIEW' && !standalone) {
          await expect(page.locator('#task-chat')).toBeVisible();
          await expect(page.locator('.chat-message')).toHaveCount(2);
          await page.screenshot({ path: process.env.TASK_STATUS_SCREENSHOT, fullPage: true });
        }
      }

      await open('BACKLOG', standalone);
      await page.locator('#task-title').fill('Unsaved title');
      await page.locator('#task-description').fill('Unsaved description');
      holdMove = true;
      await page.locator('#task-status button[data-status="OPEN"]').click();
      await expect.poll(() => Boolean(pendingMove)).toBe(true);
      assert.deepEqual(moves, [{ status: 'OPEN', position: 0 }]);
      assert.equal(saveRequests, 0, 'Status transition must not invoke Save');
      await expect(page.locator('#task-form')).toHaveAttribute('aria-busy', 'true');
      await expect(page.locator('#save-task')).toBeDisabled();
      await page.locator('#task-status button[data-status="OPEN"]').dispatchEvent('click');
      assert.equal(moves.length, 1, 'Duplicate transition is blocked');
      const route = pendingMove;
      pendingMove = null;
      holdMove = false;
      await fulfillMove(route);
      await expect(page.locator('#task-status')).toHaveAttribute('data-value', 'OPEN');
      await expect(page.locator('#task-status button[data-status="OPEN"]')).toBeDisabled();
      await expect(page.locator('#task-status button[data-status="BACKLOG"]')).toBeEnabled();
      await expect(page.locator('#task-modal')).toBeVisible();
      await expect(page.locator('#task-title')).toHaveValue('Unsaved title');
      await expect(page.locator('#task-description')).toHaveValue('Unsaved description');
      assert.equal(task.title, 'Saved title');
      assert.equal(task.description, 'Saved description');
      assert.equal(saveRequests, 0);
      if (!standalone) await expect(page.locator('.board-column[data-status="OPEN"] .task-card[data-task-id="TEST-1"]')).toBeVisible();

      await open('REVIEW', standalone);
      await page.locator('#task-title').fill('Keep after error');
      holdMove = true;
      await page.locator('#task-status button[data-status="DONE"]').click();
      await expect.poll(() => Boolean(pendingMove)).toBe(true);
      const failedRoute = pendingMove;
      pendingMove = null;
      holdMove = false;
      await failedRoute.fulfill({ status: 409, json: { detail: 'Transition rejected' } });
      await expect(page.locator('#task-status')).toHaveAttribute('data-value', 'REVIEW');
      await expect(page.locator('#task-status button[data-status="DONE"]')).toBeEnabled();
      await expect(page.locator('#task-title')).toHaveValue('Keep after error');
      assert.equal(task.status, 'REVIEW');
      assert.equal(await page.evaluate(() => window.messages[0].text), 'Transition rejected');

      await open('DONE', standalone);
      await page.locator('#task-status button[data-status="ARCHIVE"]').click();
      if (standalone) await page.waitForURL('http://board.test/archive');
      else await expect(page.locator('#task-modal')).toBeHidden();
      assert.deepEqual(moves, [{ status: 'ARCHIVE', position: 0 }]);
      assert.equal(saveRequests, 0);
    }

    await open('BACKLOG', false);
    await page.locator('#cancel-task').click();
    await page.locator('#new-task-button').click();
    await expect(page.locator('#task-mode')).toHaveValue('create');
    await expect(page.locator('#status-control')).toBeHidden();
    assert.equal(await page.locator('#task-status button').count(), 7, 'Reused buttons remain hidden during creation');
    assert.deepEqual(unexpected, []);
    assert.deepEqual(errors, []);
    console.log('PASS: seven ordered status buttons, active/available/disabled styling, both forms, responsive layout, immediate PATCH without Save, spinner, drafts, errors and ARCHIVE.');
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
