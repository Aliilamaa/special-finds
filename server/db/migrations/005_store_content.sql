CREATE TABLE store_settings (
  id smallint PRIMARY KEY,
  support_email text,
  business_phone text,
  instagram_url text,
  order_notification_email text,
  free_delivery boolean NOT NULL DEFAULT false,
  delivery_fee_inside_cents integer,
  delivery_fee_outside_cents integer,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT store_settings_singleton_check CHECK (id = 1),
  CONSTRAINT store_settings_support_email_check CHECK (
    support_email IS NULL OR (support_email = btrim(support_email) AND char_length(support_email) BETWEEN 1 AND 254)
  ),
  CONSTRAINT store_settings_phone_check CHECK (
    business_phone IS NULL OR business_phone ~ '^\+961([1-9][0-9]{6}|[78][0-9]{7})$'
  ),
  CONSTRAINT store_settings_instagram_check CHECK (
    instagram_url IS NULL OR (
      instagram_url = btrim(instagram_url)
      AND char_length(instagram_url) BETWEEN 1 AND 200
      AND instagram_url ~* '^https://(www\.)?instagram\.com/'
    )
  ),
  CONSTRAINT store_settings_order_email_check CHECK (
    order_notification_email IS NULL OR (
      order_notification_email = btrim(order_notification_email)
      AND char_length(order_notification_email) BETWEEN 1 AND 254
    )
  ),
  CONSTRAINT store_settings_inside_fee_check CHECK (
    delivery_fee_inside_cents IS NULL OR delivery_fee_inside_cents >= 0
  ),
  CONSTRAINT store_settings_outside_fee_check CHECK (
    delivery_fee_outside_cents IS NULL OR delivery_fee_outside_cents >= 0
  )
);

CREATE TRIGGER store_settings_set_updated_at
BEFORE UPDATE ON store_settings
FOR EACH ROW EXECUTE FUNCTION set_updated_at();

INSERT INTO store_settings (id) VALUES (1);

CREATE TABLE content_versions (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  section text NOT NULL,
  version integer NOT NULL,
  is_enabled boolean,
  title text,
  body text NOT NULL,
  published_at timestamptz NOT NULL,
  admin_id bigint REFERENCES admins(id) ON DELETE RESTRICT,
  CONSTRAINT content_versions_section_version_unique UNIQUE (section, version),
  CONSTRAINT content_versions_section_check CHECK (
    section IN (
      'announcement_bar',
      'text_bar',
      'delivery_policy',
      'cancellation_refund_policy',
      'privacy_policy',
      'terms_and_conditions'
    )
  ),
  CONSTRAINT content_versions_version_check CHECK (version >= 1),
  CONSTRAINT content_versions_body_check CHECK (char_length(btrim(body)) > 0),
  CONSTRAINT content_versions_structure_check CHECK ((
    (section IN ('announcement_bar', 'text_bar') AND is_enabled IS NOT NULL AND title IS NULL)
    OR (
      section IN (
        'delivery_policy',
        'cancellation_refund_policy',
        'privacy_policy',
        'terms_and_conditions'
      )
      AND is_enabled IS NULL
      AND title IS NOT NULL
      AND char_length(btrim(title)) BETWEEN 1 AND 120
    )
  ) IS TRUE)
);

CREATE INDEX content_versions_section_published_idx ON content_versions (section, version DESC);
CREATE INDEX content_versions_admin_id_idx ON content_versions (admin_id) WHERE admin_id IS NOT NULL;

CREATE TRIGGER content_versions_immutable
BEFORE UPDATE OR DELETE ON content_versions
FOR EACH ROW EXECUTE FUNCTION reject_row_changes();
