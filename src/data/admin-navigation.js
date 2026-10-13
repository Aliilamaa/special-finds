// Admin sidebar (Phase 3): the approved structure, exactly. `to` values are
// the routes registered in App.jsx; `icon` names come from AdminIcons.jsx.
// No Users, Customers, Notifications or Settings sections: one Admin
// account, notifications live behind the bell, KD Recommendation lives in a
// product's details.

export const ADMIN_NAV = [
  {
    links: [
      { label: 'Overview', to: '/admin', end: true, icon: 'overview' },
      { label: 'Orders', to: '/admin/orders', icon: 'orders' },
    ],
  },
  {
    label: 'Catalog',
    links: [
      { label: 'Products', to: '/admin/products', icon: 'products' },
      { label: 'Categories', to: '/admin/categories', icon: 'categories' },
      { label: 'Brands', to: '/admin/brands', icon: 'brands' },
      { label: 'Inventory', to: '/admin/inventory', icon: 'inventory' },
    ],
  },
  {
    label: 'Finance',
    links: [
      { label: 'Transactions', to: '/admin/transactions', icon: 'transactions' },
      { label: 'Revenue', to: '/admin/revenue', icon: 'revenue' },
    ],
  },
  {
    label: 'Settings',
    links: [
      { label: 'Store Details', to: '/admin/store-details', icon: 'store' },
      { label: 'Website Content', to: '/admin/website-content', icon: 'content' },
      { label: 'Account & Security', to: '/admin/account-security', icon: 'security' },
    ],
  },
]

export function adminNavGroupForPath(pathname) {
  return ADMIN_NAV.find((group) =>
    group.label && group.links.some((link) => pathname === link.to || pathname.startsWith(`${link.to}/`)),
  )?.label ?? null
}
