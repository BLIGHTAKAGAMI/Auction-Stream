import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import HostUnlockScreen from './HostUnlockScreen';
import { SettingsProvider } from '../../context/SettingsContext';
import { DEFAULT_SETTINGS } from '../../utils/constants';

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('HostUnlockScreen', () => {
  it('submits trimmed host key to onUnlock', async () => {
    const onUnlock = vi.fn().mockResolvedValue({ ok: true });
    render(<HostUnlockScreen onUnlock={onUnlock} error={null} />);

    const input = screen.getByLabelText('Host Key');
    expect(input).toHaveAttribute('type', 'password');

    fireEvent.change(input, { target: { value: '  super-secret-key  ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Buka Dashboard' }));

    await waitFor(() => {
      expect(onUnlock).toHaveBeenCalledTimes(1);
      expect(onUnlock).toHaveBeenCalledWith('super-secret-key');
    });
  });

  it('disables submit and input while onUnlock is pending', async () => {
    const pending = deferred();
    const onUnlock = vi.fn().mockReturnValue(pending.promise);
    render(<HostUnlockScreen onUnlock={onUnlock} error={null} />);

    const input = screen.getByLabelText('Host Key');
    const submitBtn = screen.getByRole('button', { name: 'Buka Dashboard' });

    fireEvent.change(input, { target: { value: 'my-host-key' } });
    fireEvent.click(submitBtn);

    expect(onUnlock).toHaveBeenCalledTimes(1);
    expect(submitBtn).toBeDisabled();
    expect(input).toBeDisabled();
    expect(submitBtn).toHaveTextContent('Memuat…');

    fireEvent.click(submitBtn);
    expect(onUnlock).toHaveBeenCalledTimes(1);

    await act(async () => {
      pending.resolve({ ok: true });
    });

    await waitFor(() => {
      expect(submitBtn).toBeEnabled();
      expect(input).toBeEnabled();
    });
  });

  it('displays error alert on failure from prop or rejected/failed onUnlock', async () => {
    const onUnlock = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, error: 'Kunci host salah.' })
      .mockResolvedValueOnce({ ok: false });

    const { rerender } = render(
      <HostUnlockScreen onUnlock={onUnlock} error="Sesi host tidak valid." />,
    );

    expect(screen.getByRole('alert')).toHaveTextContent('Sesi host tidak valid.');

    fireEvent.change(screen.getByLabelText('Host Key'), {
      target: { value: 'wrong-1' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Buka Dashboard' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Kunci host salah.');

    fireEvent.change(screen.getByLabelText('Host Key'), {
      target: { value: 'wrong-2' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Buka Dashboard' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Host key tidak valid atau ditolak server.',
    );

    rerender(<HostUnlockScreen onUnlock={onUnlock} error={null} />);
  });

  it('does not submit empty/whitespace key and supports EN translations', async () => {
    const onUnlock = vi.fn().mockResolvedValue({ ok: true });
    render(
      <SettingsProvider initialSettings={{ ...DEFAULT_SETTINGS, language: 'en' }}>
        <HostUnlockScreen onUnlock={onUnlock} error={null} />
      </SettingsProvider>,
    );

    fireEvent.change(screen.getByLabelText('Host Key'), {
      target: { value: '   ' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Unlock Dashboard' }));

    expect(onUnlock).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Invalid host key or rejected by server.',
    );
  });
});
