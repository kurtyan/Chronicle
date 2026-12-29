import { test, expect, type Page } from '@playwright/test'
import http from 'node:http'

async function startMockLlm() {
  const calls: any[] = []
  const server = http.createServer((req, res) => {
    let body = ''
    req.on('data', (chunk) => { body += chunk })
    req.on('end', () => {
      const parsed = body ? JSON.parse(body) : {}
      calls.push(parsed)
      const raw = parsed.messages?.[1]?.content ?? ''
      let input: any = { tasks: [] }
      try { input = raw ? JSON.parse(raw) : { tasks: [] } } catch { input = { tasks: [] } }
      const content = Array.isArray(input.tasks)
        ? JSON.stringify({
            taskSummaries: input.tasks.map((task: any) => ({
              taskId: task.taskId,
              summary: `已整理 ${task.title} 的本周进展。`,
            })),
            narrativeMarkdown: '## 本周总结\n已根据本周记录写出周报。\n\n## 下周待办\n继续跟进未完成事项。',
          })
        : JSON.stringify({ latestProgress: '已记录本周进展。', nextStep: '', recommendedNextStep: '' })
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({
        choices: [{ finish_reason: 'stop', message: { content } }],
      }))
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Mock LLM server did not bind')
  return {
    baseUrl: `http://127.0.0.1:${address.port}/v1`,
    calls,
    close: () => new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())),
  }
}

async function createLoggedTask(page: Page, title: string, content: string) {
  const created = await page.request.post('/api/tasks', { data: { title, type: 'TODO', priority: 'MEDIUM' } })
  expect(created.ok()).toBeTruthy()
  const task = await created.json()
  const log = await page.request.post(`/api/tasks/${task.id}/logs`, { data: { type: 'log', content } })
  expect(log.ok()).toBeTruthy()
  return task
}

test('Report week view generates, persists, copies, and regenerates a weekly report', async ({ page }) => {
  const mock = await startMockLlm()
  const original = await (await page.request.get('/api/settings/llm')).json()
  try {
    await page.request.put('/api/settings/start-of-day-offset', { data: { offset: 0 } })
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write']).catch(() => {})
    const title = `WeeklyUI-${Date.now()}`
    const task = await createLoggedTask(page, title, '<p>完成本周验证 https://bts.company.net/AADE-2002 https://github.com/acme/app/pull/34</p>')
    for (let i = 0; i < 8; i++) {
      await createLoggedTask(page, `${title}-extra-${i}`, `<p>补充本周记录 ${i} https://bts.company.net/AADE-21${i}0</p>`)
    }
    await page.request.put('/api/settings/llm', {
      data: { ...original, baseUrl: mock.baseUrl, model: 'weekly-ui-model', timeoutMs: 5000 },
    })

    await page.goto('/report?lang=zh-CN')
    await page.getByRole('button', { name: '周', exact: true }).click()
    await expect(page.getByTestId('weekly-report-open')).toBeVisible()
    await expect(page.getByTestId('weekly-report-dialog')).toHaveCount(0)
    await expect(page.getByTestId('weekly-report-overview')).toHaveCount(0)
    await page.getByTestId('weekly-report-open').click()
    const dialog = page.getByTestId('weekly-report-dialog')
    await expect(dialog).toBeVisible()
    await expect(page.getByTestId('weekly-report-range')).toBeVisible()
    await page.getByTestId('weekly-report-generate').click()
    await expect(page.getByTestId('weekly-report-confirm')).toBeVisible()
    await expect(page.getByTestId('weekly-report-confirm-range')).toContainText('~')
    await page.getByTestId('weekly-report-confirm-generate').click()
    await expect(page.getByTestId('weekly-report-overview')).toContainText(title, { timeout: 15_000 })
    const btsLink = page.getByTestId('weekly-report-overview').getByRole('link', { name: 'https://bts.company.net/AADE-2002' })
    const prLink = page.getByTestId('weekly-report-overview').getByRole('link', { name: 'https://github.com/acme/app/pull/34' })
    await expect(btsLink).toHaveAttribute('href', 'https://bts.company.net/AADE-2002')
    await expect(prLink).toHaveAttribute('href', 'https://github.com/acme/app/pull/34')
    const summaryHeading = page.getByTestId('weekly-report-markdown').getByRole('heading', { name: '本周总结' })
    const nextHeading = page.getByTestId('weekly-report-markdown').getByRole('heading', { name: '下周待办' })
    await expect(summaryHeading).toBeVisible()
    await expect(nextHeading).toBeVisible()
    await expect(page.getByTestId('weekly-report-markdown')).not.toContainText('## 本周总结')
    const summaryBox = await summaryHeading.boundingBox()
    const tableBox = await page.getByTestId('weekly-report-overview').boundingBox()
    expect(summaryBox && tableBox && summaryBox.y < tableBox.y).toBeTruthy()
    await page.context().route('https://bts.company.net/**', route => route.fulfill({ body: 'ticket' }))
    const opened = page.waitForEvent('popup')
    await btsLink.click()
    const popup = await opened
    await expect(popup).toHaveURL('https://bts.company.net/AADE-2002')
    await popup.close()

    const weekStart = await page.evaluate(() => {
      const monday = new Date()
      monday.setHours(0, 0, 0, 0)
      monday.setDate(monday.getDate() - (monday.getDay() + 6) % 7)
      const year = monday.getFullYear()
      const month = String(monday.getMonth() + 1).padStart(2, '0')
      const day = String(monday.getDate()).padStart(2, '0')
      return `${year}-${month}-${day}`
    })
    const saved = await (await page.request.get(`/api/reports/weekly?weekStart=${weekStart}`)).json()
    expect(saved.snapshot.overview.some((row: { taskId: string }) => row.taskId === task.id)).toBe(true)
    expect(saved.snapshot.reportMarkdown).toContain(title)

    await page.reload()
    await page.getByRole('button', { name: '周', exact: true }).click()
    await expect(page.getByTestId('weekly-report-dialog')).toHaveCount(0)
    await page.getByTestId('weekly-report-open').click()
    await expect(page.getByTestId('weekly-report-overview')).toContainText(title)
    await page.getByTestId('weekly-report-copy').click()
    await expect(page.getByTestId('weekly-report-copy')).toContainText(/已复制|Copied/)

    await page.request.post(`/api/tasks/${task.id}/logs`, { data: { type: 'log', content: '<p>又补了一条本周记录</p>' } })
    await page.reload()
    await page.getByRole('button', { name: '周', exact: true }).click()
    await page.getByTestId('weekly-report-open').click()
    await expect(page.getByText('任务记录已变化，当前周报仍是上次保存的快照。')).toBeVisible()
    await page.getByTestId('weekly-report-regenerate').click()
    await page.getByTestId('weekly-report-confirm-generate').click()
    await expect(page.getByText('任务记录已变化，当前周报仍是上次保存的快照。')).toHaveCount(0, { timeout: 15_000 })
    const regenerated = await (await page.request.get(`/api/reports/weekly?weekStart=${weekStart}`)).json()
    expect(regenerated.snapshot.fingerprintStatus).toBe('fresh')
    expect(mock.calls.length).toBeGreaterThanOrEqual(2)
  } finally {
    await page.request.put('/api/settings/llm', { data: original })
    await page.request.put('/api/settings/start-of-day-offset', { data: { offset: 5 } })
    await mock.close()
  }
})

test('Weekly Report settings expose prompt, tokens, and call logs', async ({ page }) => {
  await page.goto('/settings?lang=en')
  await page.getByRole('button', { name: 'Provider', exact: true }).click()
  await expect(page.getByRole('spinbutton', { name: 'Weekly Report Max Tokens', exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Weekly Report', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Weekly Report', exact: true })).toBeVisible()
  await expect(page.getByPlaceholder('Weekly report prompt')).toHaveValue(/taskSummaries/)
  await expect(page.getByRole('button', { name: 'Restore Default', exact: true })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Call Logs', exact: true })).toBeVisible()
})
