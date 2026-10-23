// Functional suites place many orders from one address with one customer contact. The WP3 checkout limits that
// would stop them have their own suite (checkout-abuse.test.js); everywhere else they are lifted explicitly.
const UNLIMITED = Object.freeze({ consume: () => 0, reportable: () => false, reset() {}, resetAll() {} })
export const WITHOUT_ORDER_LIMITS = Object.freeze({ checkoutRateLimiter: UNLIMITED, checkoutGlobalRateLimiter: UNLIMITED, ordersPerContactPerDay: Infinity })
