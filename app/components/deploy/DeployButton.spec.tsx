import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { DeployButton } from '~/components/deploy/DeployButton';
import { workbenchStore } from '~/lib/stores/workbench';

describe('DeployButton', () => {
  beforeEach(() => {
    localStorage.clear();
    workbenchStore.previews.set([{ port: 5173, ready: true, baseUrl: 'http://localhost:5173' }] as never);
  });

  it('keeps all four deploy options clickable when disconnected and opens inline auth prompts instead of dead buttons', async () => {
    render(<DeployButton label="Publish" />);

    const trigger = screen.getByRole('button', { name: /Publish/i });
    expect((trigger as HTMLButtonElement).disabled).toBe(false);

    fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false });
    fireEvent.click(trigger);

    const netlifyItem = await screen.findByText(/Netlify/i);
    const vercelItem = screen.getByText(/Vercel/i);
    const githubItem = screen.getByText(/GitHub/i);
    const gitlabItem = screen.getByText(/GitLab/i);

    for (const item of [netlifyItem, vercelItem, githubItem, gitlabItem]) {
      const menuItem = item.closest('[role="menuitem"]');
      expect(menuItem?.getAttribute('aria-disabled')).not.toBe('true');
    }

    fireEvent.click(vercelItem);
    expect(await screen.findByRole('heading', { name: /Connect to Vercel/i })).toBeTruthy();
  });
});
