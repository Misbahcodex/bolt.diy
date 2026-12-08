import { fireEvent, render, screen } from '@testing-library/react';
import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { OrixEmptyState } from '~/components/chat/OrixEmptyState';

describe('OrixEmptyState clean prompt composer & plus menu', () => {
  it('renders concise heading, short placeholder, and keeps the surface beneath the composer empty', () => {
    const { container } = render(
      <OrixEmptyState
        input=""
        onInputChange={vi.fn()}
        onSendMessage={vi.fn()}
        handleFileUpload={vi.fn()}
        enhancePrompt={vi.fn()}
        setAgentMode={vi.fn()}
        setChatMode={vi.fn()}
        startListening={vi.fn()}
        stopListening={vi.fn()}
        importChat={vi.fn()}
      />,
    );

    expect(screen.getByRole('heading', { name: "Let's build and prototype." })).toBeDefined();
    expect(screen.getByPlaceholderText('Build a web app that...')).toBeDefined();

    // Surface below prompt input should be empty
    expect(container.querySelector('#examples')).toBeNull();
    expect(screen.queryByText('Build an application')).toBeNull();
    expect(screen.queryByText('Or import:')).toBeNull();
  });

  it('opens the plus menu with upload image/file, import folder, import ZIP, and clone a repo options', async () => {
    const onSendMessage = vi.fn();
    const handleFileUpload = vi.fn();

    const { rerender } = render(
      <OrixEmptyState
        input=""
        onInputChange={vi.fn()}
        onSendMessage={onSendMessage}
        handleFileUpload={handleFileUpload}
        enhancePrompt={vi.fn()}
        importChat={vi.fn()}
      />,
    );

    const plusBtn = screen.getByRole('button', { name: 'Attach file or import project' });
    fireEvent.pointerDown(plusBtn, { button: 0, ctrlKey: false });
    fireEvent.click(plusBtn);

    const uploadOption = await screen.findByRole('menuitem', { name: 'Upload image or file' });
    expect(uploadOption).toBeDefined();
    expect(screen.getByRole('menuitem', { name: 'Import folder' })).toBeDefined();
    expect(screen.getByRole('menuitem', { name: 'Import ZIP' })).toBeDefined();
    expect(screen.getByRole('menuitem', { name: 'Clone a repo' })).toBeDefined();

    fireEvent.click(uploadOption);
    expect(handleFileUpload).toHaveBeenCalledTimes(1);

    const runBtnEmpty = screen.getByTitle('Run prompt') as HTMLButtonElement;
    expect(runBtnEmpty.disabled).toBe(true);

    rerender(
      <OrixEmptyState
        input="Create a notes app"
        onInputChange={vi.fn()}
        onSendMessage={onSendMessage}
        handleFileUpload={handleFileUpload}
        enhancePrompt={vi.fn()}
        importChat={vi.fn()}
      />,
    );

    const textarea = screen.getByPlaceholderText('Build a web app that...');
    fireEvent.keyDown(textarea, { key: 'Enter', shiftKey: false });
    expect(onSendMessage).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTitle('Run prompt'));
    expect(onSendMessage).toHaveBeenCalledTimes(2);
  });
});
