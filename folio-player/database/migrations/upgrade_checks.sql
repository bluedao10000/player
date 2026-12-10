
-- name: siteKnowledge
SELECT to_regclass('site_knowledge_heads') IS NOT NULL

-- name: readerPositionLanguages
SELECT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'reader_positions'::regclass AND attname = 'title_lang' AND NOT attisdropped)

-- name: explorationResponseLocale
SELECT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'exploration_turns'::regclass AND attname = 'response_locale' AND NOT attisdropped)

-- name: globalReader
SELECT to_regclass('web3_payment_orders') IS NOT NULL

-- name: payPal
SELECT to_regclass('paypal_payment_orders') IS NOT NULL
