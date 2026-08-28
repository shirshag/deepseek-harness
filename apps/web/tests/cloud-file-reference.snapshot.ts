// @vitest-environment jsdom
// The assembled Web graph owns the handoff from Cloud Files to a normal text
// prompt: the fixture returns a staged download, the workspace bundle inserts
// its reference through the conversation input service, and the input-trigger
// source expands it only when the message is sent.
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { expect, it } from 'vitest'
import { installAssembledBootEnv, mountAssembledApp } from './assembled-boot.ts'

installAssembledBootEnv()

it('adds a downloaded cloud file as a friendly chip and submits its staged workspace instruction', async () => {
  mountAssembledApp()

  const tree = await screen.findByRole('tree', { name: 'Sessions' }, { timeout: 10_000 })
  const start = tree.querySelector<HTMLButtonElement>('button[aria-label="New session in fixture"]')
  if (start === null) throw new Error('fixture Workspace new-session action missing')
  fireEvent.click(start)
  const textarea = await screen.findByPlaceholderText('Describe what you want to build', {}, { timeout: 10_000 }) as HTMLTextAreaElement

  fireEvent.click(screen.getByRole('button', { name: 'Cloud files' }))
  const dialog = await screen.findByRole('dialog', { name: 'Cloud files' })
  fireEvent.click(within(dialog).getByRole('button', { name: 'Download' }))
  await within(dialog).findByText('Ready in workspace')
  expect(dialog.textContent).not.toContain('.dsh-cloud')

  fireEvent.click(within(dialog).getByRole('button', { name: 'Use in chat' }))
  await waitFor(() => {
    expect(document.querySelector('[data-decoration="chip"]')?.textContent).toBe('welcome.md')
  })
  expect(textarea.value).toBe('\uFFFC ')
  fireEvent.change(textarea, { target: { value: `${textarea.value}Please inspect this file.` } })
  fireEvent.click(within(dialog).getByRole('button', { name: 'Done' }))
  await waitFor(() => { expect(screen.queryByRole('dialog', { name: 'Cloud files' })).toBeNull() })
  fireEvent.click(screen.getByRole('button', { name: 'Send message' }))

  const submitted = await screen.findByText(/Use the staged workspace file at \.dsh-cloud\/welcome\.md\./)
  expect(submitted.textContent).toMatchInlineSnapshot('"Use the staged workspace file at .dsh-cloud/welcome.md. Inspect it with workspace tools before responding. Please inspect this file."')
})
