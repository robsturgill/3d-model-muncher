// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { Progress } from '../../src/components/ui/progress';

const indicator = () => screen.getByRole('progressbar').firstElementChild as HTMLElement;

describe('Progress', () => {
  it('tells assistive tech the value', () => {
    render(<Progress value={40} aria-label="Copying" />);
    const bar = screen.getByRole('progressbar', { name: 'Copying' });
    expect(bar).toHaveAttribute('aria-valuenow', '40');
    expect(bar).toHaveAttribute('data-state', 'loading');
  });

  it('stays indeterminate without a value', () => {
    render(<Progress />);
    expect(screen.getByRole('progressbar')).not.toHaveAttribute('aria-valuenow');
    expect(indicator().style.width).toBe('40%');
    expect(indicator().style.animation).toContain('progress-indeterminate');
  });

  it.each([[0, 'translateX(-100%)'], [50, 'translateX(-50%)'], [100, 'translateX(-0%)']])(
    'draws %s the same as before', (value, transform) => {
      render(<Progress value={value} />);
      expect(indicator().style.width).toBe('100%');
      expect(indicator().style.transform).toBe(transform);
    });

  it('keeps an out-of-range value inside the range for assistive tech', () => {
    render(<Progress value={120} />);
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '100');
  });
});
