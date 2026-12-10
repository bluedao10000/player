# Regional pricing

Separate product identity, versioned regional price, quote, payment token and membership grant. Use ISO 4217 currency codes and integer fiat minor units. USD, EUR and GBP use two decimal places, while JPY and KRW use zero. Token amounts use independently configured contract decimals and integer units. Use an exact rational or decimal quote conversion with explicit rounding and expiration. Serialize large amounts as strings at JSON boundaries.

Snapshot currency, minor units, region, rate source, conversion precision, token units and price version on order creation. Only the server selects a valid price. Track credits separately from currency. An absent price disables purchase for that offer.

**Decision Required** — approve regions, tiers, billing intervals, taxes, displayed prices and included credits. USD is the proposed first quote currency.
