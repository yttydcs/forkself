import { render } from '@testing-library/react'
import { expect, it } from 'vitest'
import { ConfigurationIcon } from './configuration-icon'
import { configurationCategories } from './resource-contract'

it('gives every semantic configuration category a distinct decorative glyph', () => {
  const view = render(<>{configurationCategories.map(category => <ConfigurationIcon key={category} category={category} />)}</>)
  const icons = [...view.container.querySelectorAll('svg')]
  expect(icons).toHaveLength(configurationCategories.length)
  expect(new Set(icons.map(icon => icon.innerHTML)).size).toBe(configurationCategories.length)
  expect(icons.every(icon => icon.getAttribute('aria-hidden') === 'true')).toBe(true)
})
