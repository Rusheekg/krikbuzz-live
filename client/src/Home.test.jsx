import { render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import Home from './Home.jsx';

it('shows the header eyebrow and lede', () => {
  vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})));
  render(<Home />);
  expect(screen.getByText('Cricket')).toBeInTheDocument();
  expect(screen.getByText('Ball-by-ball scores, over predictions, fan chat, and answers to your match questions.')).toBeInTheDocument();
  vi.unstubAllGlobals();
});
