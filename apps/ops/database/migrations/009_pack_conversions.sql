ALTER TABLE growth.pack_links
  ADD COLUMN IF NOT EXISTS guest_turn3_users integer CHECK (guest_turn3_users BETWEEN 0 AND guest_turn2_users),
  ADD COLUMN IF NOT EXISTS claimed_users integer CHECK (claimed_users BETWEEN registered_users AND guest_turn1_users);
