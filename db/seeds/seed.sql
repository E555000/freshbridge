-- FreshBridge Synthetic Seed Data
-- Password for all synthetic users: FreshBridge!Demo2026
-- Hash: Argon2id m=19456,t=2,p=1

BEGIN;

-- Service areas
INSERT INTO service_areas (code, name) VALUES
  ('AREA-NORTH',   'North District'),
  ('AREA-CENTRAL', 'Central District'),
  ('AREA-SOUTH',   'South District')
ON CONFLICT (code) DO NOTHING;

-- Adjacencies (symmetric)
INSERT INTO service_area_adjacencies (area_id, adjacent_area_id)
SELECT a.id, b.id FROM service_areas a, service_areas b
WHERE (a.code = 'AREA-NORTH'   AND b.code = 'AREA-CENTRAL')
   OR (a.code = 'AREA-CENTRAL' AND b.code = 'AREA-NORTH')
   OR (a.code = 'AREA-CENTRAL' AND b.code = 'AREA-SOUTH')
   OR (a.code = 'AREA-SOUTH'   AND b.code = 'AREA-CENTRAL')
ON CONFLICT DO NOTHING;

-- Food policy
INSERT INTO food_policy_versions (id, version_code, description, is_active) VALUES
  ('00000000-0000-4000-8000-000000000001', 'v1.0', 'Initial synthetic food redistribution policy', TRUE)
ON CONFLICT (version_code) DO NOTHING;

-- Food categories
INSERT INTO food_categories (policy_version_id, code, name, storage_requirement, is_permitted) VALUES
  ('00000000-0000-4000-8000-000000000001', 'PRODUCE',              'Fresh Produce',           'AMBIENT', TRUE),
  ('00000000-0000-4000-8000-000000000001', 'BAKERY',               'Packaged Bakery',         'AMBIENT', TRUE),
  ('00000000-0000-4000-8000-000000000001', 'DAIRY_CHILLED',        'Chilled Dairy',           'CHILLED', TRUE),
  ('00000000-0000-4000-8000-000000000001', 'FROZEN_MEALS',         'Frozen Prepared Meals',   'FROZEN',  TRUE),
  ('00000000-0000-4000-8000-000000000001', 'EXCLUDED_RAW_POULTRY', 'Raw Poultry (Excluded)',  'CHILLED', FALSE)
ON CONFLICT (code) DO NOTHING;

-- Organizations
INSERT INTO organizations (id, name, org_type, status, verification_status, service_area_id)
SELECT '10000000-0000-4000-8000-000000000001', 'FreshMart Grocer (Synthetic)',   'BUSINESS', 'ACTIVE', 'VERIFIED',   id FROM service_areas WHERE code = 'AREA-CENTRAL'
ON CONFLICT (id) DO NOTHING;

INSERT INTO organizations (id, name, org_type, status, verification_status, service_area_id)
SELECT '10000000-0000-4000-8000-000000000002', 'Unverified Bakery (Synthetic)',  'BUSINESS', 'ACTIVE', 'UNVERIFIED', id FROM service_areas WHERE code = 'AREA-NORTH'
ON CONFLICT (id) DO NOTHING;

INSERT INTO organizations (id, name, org_type, status, verification_status, service_area_id)
SELECT '10000000-0000-4000-8000-000000000003', 'Hope Kitchen NGO (Synthetic)',   'NGO',      'ACTIVE', 'VERIFIED',   id FROM service_areas WHERE code = 'AREA-CENTRAL'
ON CONFLICT (id) DO NOTHING;

INSERT INTO organizations (id, name, org_type, status, verification_status, service_area_id)
SELECT '10000000-0000-4000-8000-000000000004', 'Northside Relief NGO (Synthetic)','NGO',    'ACTIVE', 'VERIFIED',   id FROM service_areas WHERE code = 'AREA-NORTH'
ON CONFLICT (id) DO NOTHING;

-- Recipient capabilities
INSERT INTO recipient_capabilities (organization_id, supports_ambient, supports_chilled, supports_frozen, pickup_window_start, pickup_window_end)
VALUES
  ('10000000-0000-4000-8000-000000000003', TRUE, TRUE,  FALSE, NOW() - INTERVAL '2 hours', NOW() + INTERVAL '12 hours'),
  ('10000000-0000-4000-8000-000000000004', TRUE, FALSE, FALSE, NOW() - INTERVAL '2 hours', NOW() + INTERVAL '12 hours')
ON CONFLICT (organization_id) DO NOTHING;

-- Category capacities for NGOs
INSERT INTO category_capacity (organization_id, category_id, unit, max_capacity)
SELECT '10000000-0000-4000-8000-000000000003', id, 'KG',   100.000 FROM food_categories WHERE code = 'PRODUCE'
ON CONFLICT (organization_id, category_id, unit) DO NOTHING;

INSERT INTO category_capacity (organization_id, category_id, unit, max_capacity)
SELECT '10000000-0000-4000-8000-000000000003', id, 'UNIT', 200     FROM food_categories WHERE code = 'BAKERY'
ON CONFLICT (organization_id, category_id, unit) DO NOTHING;

INSERT INTO category_capacity (organization_id, category_id, unit, max_capacity)
SELECT '10000000-0000-4000-8000-000000000004', id, 'KG',   50.000  FROM food_categories WHERE code = 'PRODUCE'
ON CONFLICT (organization_id, category_id, unit) DO NOTHING;

-- Synthetic users (password: FreshBridge!Demo2026)
INSERT INTO users (id, email, password_hash, full_name, status, is_platform_admin) VALUES
  ('20000000-0000-4000-8000-000000000001', 'donor@freshmart.example',   '$argon2id$v=19$m=19456,t=2,p=1$JsywjSJ2S4V6Hp6Df75ngw$tguEy9gIBC/s3ePdYzThstyDMF5St4gXEodn62IwWQo', 'Synthetic Donor Operator',   'ACTIVE', FALSE),
  ('20000000-0000-4000-8000-000000000002', 'unverified@bakery.example', '$argon2id$v=19$m=19456,t=2,p=1$JsywjSJ2S4V6Hp6Df75ngw$tguEy9gIBC/s3ePdYzThstyDMF5St4gXEodn62IwWQo', 'Synthetic Unverified Donor', 'ACTIVE', FALSE),
  ('20000000-0000-4000-8000-000000000003', 'ngo@hopekitchen.example',   '$argon2id$v=19$m=19456,t=2,p=1$JsywjSJ2S4V6Hp6Df75ngw$tguEy9gIBC/s3ePdYzThstyDMF5St4gXEodn62IwWQo', 'Synthetic NGO Operator',    'ACTIVE', FALSE),
  ('20000000-0000-4000-8000-000000000004', 'ngo@northside.example',     '$argon2id$v=19$m=19456,t=2,p=1$JsywjSJ2S4V6Hp6Df75ngw$tguEy9gIBC/s3ePdYzThstyDMF5St4gXEodn62IwWQo', 'Synthetic Northside NGO',   'ACTIVE', FALSE),
  ('20000000-0000-4000-8000-000000000099', 'admin@freshbridge.example', '$argon2id$v=19$m=19456,t=2,p=1$JsywjSJ2S4V6Hp6Df75ngw$tguEy9gIBC/s3ePdYzThstyDMF5St4gXEodn62IwWQo', 'Synthetic Platform Admin',  'ACTIVE', TRUE)
ON CONFLICT (email) DO UPDATE SET password_hash = EXCLUDED.password_hash;

-- Memberships
INSERT INTO memberships (user_id, organization_id, role, status) VALUES
  ('20000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000001', 'OWNER',    'ACTIVE'),
  ('20000000-0000-4000-8000-000000000002', '10000000-0000-4000-8000-000000000002', 'OWNER',    'ACTIVE'),
  ('20000000-0000-4000-8000-000000000003', '10000000-0000-4000-8000-000000000003', 'OPERATOR', 'ACTIVE'),
  ('20000000-0000-4000-8000-000000000004', '10000000-0000-4000-8000-000000000004', 'OWNER',    'ACTIVE')
ON CONFLICT (user_id, organization_id) DO NOTHING;

COMMIT;
