// @vitest-environment jsdom
import { render } from '@testing-library/react';
import { describe, it, expect } from 'vitest';

import { LoadingSkeleton } from './LoadingSkeleton';

describe('LoadingSkeleton', () => {
  it('renders with default dimensions', () => {
    const { container } = render(<LoadingSkeleton />);
    const el = container.firstChild as HTMLElement;

    expect(el.className).toContain('animate-pulse');
    expect(el.style.width).toBe('300px');
    expect(el.style.height).toBe('80px');
  });

  it('renders with custom dimensions', () => {
    const { container } = render(<LoadingSkeleton width={200} height={50} />);
    const el = container.firstChild as HTMLElement;

    expect(el.style.width).toBe('200px');
    expect(el.style.height).toBe('50px');
  });
});
