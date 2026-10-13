// Admin icons, drawn in the storefront's icon style: a 24px grid, 1.6 stroke,
// round ends. Decorative by default; the control around one carries its name.
const PATHS = {
  menu: 'M4 7h16M4 12h16M4 17h16',
  bell: 'M6 9a6 6 0 0112 0c0 4 1.5 5.5 1.5 5.5h-15S6 13 6 9zM10 18a2 2 0 004 0',
  search: 'M11 4.5a6.5 6.5 0 110 13 6.5 6.5 0 010-13zM16 16l4.5 4.5',
  overview: 'M4 11l8-6.5 8 6.5M6 9.5V19h4.5v-5h3v5H18V9.5',
  orders: 'M6 8h12l-1 12H7L6 8zM9 8V6.5a3 3 0 016 0V8',
  products: 'M4 12.5V4.5h8l8 8-8 8-8-8zM8.5 7.75a.75.75 0 100 1.5.75.75 0 000-1.5z',
  categories: 'M4 4h6.5v6.5H4zM13.5 4H20v6.5h-6.5zM4 13.5h6.5V20H4zM13.5 13.5H20V20h-6.5z',
  brands: 'M12 4l2.4 4.9 5.4.8-3.9 3.8.9 5.4L12 16.3l-4.8 2.6.9-5.4-3.9-3.8 5.4-.8z',
  inventory: 'M4 8l8-4 8 4v8l-8 4-8-4V8zM4 8l8 4 8-4M12 12v8',
  transactions: 'M5 8h13l-3-3M19 16H6l3 3',
  revenue: 'M4 20h16M7 16v-4M12 16V8M17 16V5',
  store: 'M4.5 9.5L6 5h12l1.5 4.5M5 9.5V19h14V9.5M4.5 9.5h15M10 19v-5h4v5',
  content: 'M5 4.5h14v15H5zM5 9h14M10 9v10.5',
  security: 'M12 3.5l7 3v5.25c0 4.25-2.9 7.3-7 8.75-4.1-1.45-7-4.5-7-8.75V6.5l7-3zM9.25 12l1.75 1.75 3.75-4',
  logout: 'M14 5h5v14h-5M10 8l-4 4 4 4M6 12h10',
  chevron: 'M6 9l6 6 6-6',
  plus: 'M12 5v14M5 12h14',
  view: 'M2.5 12s3.5-6.5 9.5-6.5S21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12zM12 9.5a2.5 2.5 0 100 5 2.5 2.5 0 000-5z',
  edit: 'M5 19l1-4L16 5l3 3L9 18l-4 1z',
  truck: 'M3 6.5h11v9.5H3zM14 9.5h4l3 3v3.5h-7M7.5 19a1.5 1.5 0 100-3 1.5 1.5 0 000 3zM17 19a1.5 1.5 0 100-3 1.5 1.5 0 000 3z',
  cash: 'M12 3.5a8.5 8.5 0 110 17 8.5 8.5 0 010-17zM14.5 9.5c-.4-.9-1.3-1.5-2.5-1.5-1.5 0-2.5.8-2.5 1.9 0 2.8 5 1.4 5 4.2 0 1.1-1 1.9-2.5 1.9-1.2 0-2.1-.6-2.5-1.5M12 6.5V8M12 16v1.5',
  image: 'M4 5h16v14H4zM4 15.5l4.5-4.5 4 4 3-3 4.5 4.5M15.5 8a1.5 1.5 0 100 3 1.5 1.5 0 000-3z',
  up: 'M12 19V5M6 11l6-6 6 6',
  down: 'M12 5v14M6 13l6 6 6-6',
  more: 'M12 5.25a1.25 1.25 0 100 2.5 1.25 1.25 0 000-2.5zM12 10.75a1.25 1.25 0 100 2.5 1.25 1.25 0 000-2.5zM12 16.25a1.25 1.25 0 100 2.5 1.25 1.25 0 000-2.5z',
  power: 'M12 4v7M7.5 6.8a7 7 0 109 0',
  trash: 'M4 7h16M9.5 7V5.5a1 1 0 011-1h3a1 1 0 011 1V7M6.5 7l.8 11.6a1.5 1.5 0 001.5 1.4h6.4a1.5 1.5 0 001.5-1.4L17.5 7M10.25 11v5.5M13.75 11v5.5',
  adjust: 'M5 7h9M18 7h1M5 17h3M12 17h7M14 5v4M8 15v4',
  back: 'M15 6l-6 6 6 6',
  close: 'M6.5 6.5l11 11M17.5 6.5l-11 11',
  history: 'M9.5 7H20M9.5 12H20M9.5 17H20M4.5 7h.01M4.5 12h.01M4.5 17h.01',
  threshold: 'M12 4.5l8.5 15h-17L12 4.5zM12 10v4M12 16.75v.01',
  next: 'M9 6l6 6-6 6',
  options: 'M4 7h16M4 12h16M4 17h10M18 15.5v4M16 17.5h4',
  variants: 'M7 4.5h10v4H7zM4.5 15.5h6v4h-6zM13.5 15.5h6v4h-6zM12 8.5v3.5M7.5 15.5V12h9v3.5',
  archive: 'M4 5h16v4H4zM5.5 9v10h13V9M10 13h4',
  draft: 'M6.5 3.5h7.5l4 4v13H6.5zM14 3.5v4h4M9.5 12.5h5M9.5 16h3.5',
  upload: 'M12 15V4.5M7.5 9L12 4.5 16.5 9M5 14.5v4.5h14v-4.5',
  check: 'M12 3.5a8.5 8.5 0 110 17 8.5 8.5 0 010-17zM8.5 12.25l2.5 2.5 4.5-5',
  error: 'M12 3.5a8.5 8.5 0 110 17 8.5 8.5 0 010-17zM9.5 9.5l5 5M14.5 9.5l-5 5',
  primary: 'M6 5h12M12 19V9M7.5 13.5L12 9l4.5 4.5',
  restore: 'M9 14L4.5 9.5 9 5M4.5 9.5h10a5 5 0 010 10H11',
}

export function Icon({ name, size = 20 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path
        d={PATHS[name]}
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}
