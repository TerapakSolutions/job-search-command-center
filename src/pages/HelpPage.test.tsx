/** @jest-environment jsdom */
import fs from 'node:fs';
import path from 'node:path';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import HelpPage, { CLASSIFICATION_GLOSSARY } from './HelpPage';
import { EMAIL_CLASSIFICATIONS } from '../../server/lib/emailClassificationTypes';

describe('HelpPage', () => {
  it('has a glossary line for exactly the classifications the pipeline emits', () => {
    expect(Object.keys(CLASSIFICATION_GLOSSARY).sort()).toEqual([...EMAIL_CLASSIFICATIONS].sort());
  });

  it('renders the quick start and every classification', () => {
    render(
      <MemoryRouter>
        <HelpPage />
      </MemoryRouter>,
    );
    expect(screen.getByRole('heading', { name: 'Quick start' })).toBeTruthy();
    for (const name of EMAIL_CLASSIFICATIONS) {
      expect(screen.getByText(name, { selector: 'dt' })).toBeTruthy();
    }
  });

  it('shows only screenshots that exist, each at half its pixel size', () => {
    render(
      <MemoryRouter>
        <HelpPage />
      </MemoryRouter>,
    );
    const images = screen.getAllByRole('img');
    expect(images).toHaveLength(8);
    for (const img of images) {
      expect(img.getAttribute('alt')).toBeTruthy();
      const src = img.getAttribute('src') ?? '';
      expect(src).toMatch(/^\/help-images\//);
      const png = fs.readFileSync(path.join(process.cwd(), 'public', src));
      // PNG header: width and height are big-endian at bytes 16 and 20.
      expect(Math.floor(png.readUInt32BE(16) / 2)).toBe(Number(img.getAttribute('width')));
      expect(Math.floor(png.readUInt32BE(20) / 2)).toBe(Number(img.getAttribute('height')));
    }
  });
});
