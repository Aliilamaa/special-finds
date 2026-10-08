CREATE TABLE categories (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  parent_id bigint REFERENCES categories(id) ON DELETE RESTRICT,
  name text NOT NULL,
  slug text NOT NULL UNIQUE,
  position integer NOT NULL,
  is_active boolean NOT NULL DEFAULT true,
  image_file_id bigint REFERENCES media_files(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT categories_name_check CHECK (name = btrim(name) AND char_length(name) BETWEEN 1 AND 40),
  CONSTRAINT categories_slug_check CHECK (slug = btrim(slug) AND char_length(slug) BETWEEN 1 AND 60),
  CONSTRAINT categories_position_check CHECK (position >= 1),
  CONSTRAINT categories_not_self_parent CHECK (parent_id IS NULL OR parent_id <> id)
);

CREATE UNIQUE INDEX categories_sibling_name_unique
ON categories (parent_id, lower(name)) NULLS NOT DISTINCT;
CREATE INDEX categories_parent_id_idx ON categories (parent_id);
CREATE INDEX categories_image_file_id_idx ON categories (image_file_id) WHERE image_file_id IS NOT NULL;

CREATE FUNCTION prevent_category_cycle()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.parent_id IS NULL THEN
    RETURN NEW;
  END IF;

  IF NEW.parent_id = NEW.id THEN
    RAISE EXCEPTION 'A category cannot be its own parent' USING ERRCODE = '23514';
  END IF;

  IF EXISTS (
    WITH RECURSIVE ancestors AS (
      SELECT id, parent_id
      FROM categories
      WHERE id = NEW.parent_id
      UNION ALL
      SELECT category.id, category.parent_id
      FROM categories AS category
      JOIN ancestors ON category.id = ancestors.parent_id
    )
    SELECT 1 FROM ancestors WHERE id = NEW.id
  ) THEN
    RAISE EXCEPTION 'A category cannot be moved below one of its descendants' USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER categories_prevent_cycle
BEFORE INSERT OR UPDATE OF parent_id ON categories
FOR EACH ROW EXECUTE FUNCTION prevent_category_cycle();

CREATE TRIGGER categories_set_updated_at
BEFORE UPDATE ON categories
FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE brands (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name text NOT NULL,
  slug text NOT NULL UNIQUE,
  position integer NOT NULL,
  is_active boolean NOT NULL DEFAULT true,
  logo_file_id bigint REFERENCES media_files(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT brands_name_check CHECK (name = btrim(name) AND char_length(name) BETWEEN 1 AND 40),
  CONSTRAINT brands_slug_check CHECK (slug = btrim(slug) AND char_length(slug) BETWEEN 1 AND 60),
  CONSTRAINT brands_position_check CHECK (position >= 1)
);

CREATE UNIQUE INDEX brands_name_unique ON brands (lower(name));
CREATE INDEX brands_logo_file_id_idx ON brands (logo_file_id) WHERE logo_file_id IS NOT NULL;

CREATE TRIGGER brands_set_updated_at
BEFORE UPDATE ON brands
FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE products (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  status text NOT NULL DEFAULT 'draft',
  name text,
  slug text UNIQUE,
  sku text,
  description text,
  brand_id bigint REFERENCES brands(id) ON DELETE RESTRICT,
  category_id bigint REFERENCES categories(id) ON DELETE RESTRICT,
  base_price_cents integer,
  base_sale_price_cents integer,
  is_best_seller boolean NOT NULL DEFAULT false,
  kd_position integer,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT products_status_check CHECK (status IN ('draft', 'active', 'archived')),
  CONSTRAINT products_name_check CHECK (name IS NULL OR (name = btrim(name) AND char_length(name) BETWEEN 1 AND 80)),
  CONSTRAINT products_slug_check CHECK (slug IS NULL OR (slug = btrim(slug) AND char_length(slug) BETWEEN 1 AND 100)),
  CONSTRAINT products_sku_check CHECK (sku IS NULL OR (sku = btrim(sku) AND char_length(sku) <= 24 AND sku ~ '^[A-Za-z0-9-]+$')),
  CONSTRAINT products_description_check CHECK (description IS NULL OR char_length(description) <= 1000),
  CONSTRAINT products_base_price_check CHECK (base_price_cents IS NULL OR base_price_cents >= 0),
  CONSTRAINT products_base_sale_price_check CHECK (base_sale_price_cents IS NULL OR base_sale_price_cents > 0),
  CONSTRAINT products_sale_below_price_check CHECK (
    base_sale_price_cents IS NULL OR base_price_cents IS NULL OR base_sale_price_cents < base_price_cents
  ),
  CONSTRAINT products_kd_position_check CHECK (kd_position IS NULL OR kd_position >= 1),
  CONSTRAINT products_active_basics_check CHECK (
    status <> 'active'
    OR (
      name IS NOT NULL
      AND slug IS NOT NULL
      AND sku IS NOT NULL
      AND base_price_cents IS NOT NULL
      AND base_price_cents > 0
    )
  ),
  CONSTRAINT products_kd_position_unique UNIQUE (kd_position) DEFERRABLE INITIALLY DEFERRED
);

CREATE INDEX products_status_idx ON products (status);
CREATE INDEX products_brand_id_idx ON products (brand_id) WHERE brand_id IS NOT NULL;
CREATE INDEX products_category_id_idx ON products (category_id) WHERE category_id IS NOT NULL;
CREATE INDEX products_created_at_idx ON products (created_at DESC);

CREATE TRIGGER products_set_updated_at
BEFORE UPDATE ON products
FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE product_media (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  product_id bigint NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  media_file_id bigint NOT NULL REFERENCES media_files(id) ON DELETE RESTRICT,
  alt_text text,
  position integer NOT NULL,
  archived_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT product_media_file_unique UNIQUE (media_file_id),
  CONSTRAINT product_media_product_id_id_unique UNIQUE (product_id, id),
  CONSTRAINT product_media_alt_text_check CHECK (
    alt_text IS NULL OR (char_length(btrim(alt_text)) BETWEEN 1 AND 120)
  ),
  CONSTRAINT product_media_position_check CHECK (position >= 1)
);

CREATE INDEX product_media_product_id_idx ON product_media (product_id);
CREATE INDEX product_media_active_order_idx ON product_media (product_id, position, id) WHERE archived_at IS NULL;

CREATE TRIGGER product_media_set_updated_at
BEFORE UPDATE ON product_media
FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE product_options (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  product_id bigint NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  name text NOT NULL,
  position integer NOT NULL,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT product_options_name_check CHECK (name = btrim(name) AND char_length(name) BETWEEN 1 AND 24),
  CONSTRAINT product_options_position_check CHECK (position >= 1),
  CONSTRAINT product_options_product_id_id_unique UNIQUE (product_id, id)
);

CREATE UNIQUE INDEX product_options_name_unique ON product_options (product_id, lower(name));
CREATE INDEX product_options_product_id_idx ON product_options (product_id);

CREATE TRIGGER product_options_set_updated_at
BEFORE UPDATE ON product_options
FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE product_option_values (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  option_id bigint NOT NULL REFERENCES product_options(id) ON DELETE CASCADE,
  label text NOT NULL,
  position integer NOT NULL,
  price_adjustment_cents integer NOT NULL DEFAULT 0,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT product_option_values_label_check CHECK (label = btrim(label) AND char_length(label) BETWEEN 1 AND 24),
  CONSTRAINT product_option_values_position_check CHECK (position >= 1),
  CONSTRAINT product_option_values_adjustment_check CHECK (price_adjustment_cents >= 0),
  CONSTRAINT product_option_values_option_id_id_unique UNIQUE (option_id, id)
);

CREATE UNIQUE INDEX product_option_values_label_unique ON product_option_values (option_id, lower(label));
CREATE INDEX product_option_values_option_id_idx ON product_option_values (option_id);

CREATE TRIGGER product_option_values_set_updated_at
BEFORE UPDATE ON product_option_values
FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE product_variants (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  product_id bigint NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  combination_key text NOT NULL,
  sku text,
  price_cents integer,
  sale_price_cents integer,
  stock integer,
  low_stock_threshold integer,
  media_id bigint,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT product_variants_combination_unique UNIQUE (product_id, combination_key),
  CONSTRAINT product_variants_product_id_id_unique UNIQUE (product_id, id),
  CONSTRAINT product_variants_media_same_product_fk
    FOREIGN KEY (product_id, media_id)
    REFERENCES product_media(product_id, id)
    ON DELETE SET NULL (media_id),
  CONSTRAINT product_variants_sku_check CHECK (
    sku IS NULL OR (sku = btrim(sku) AND char_length(sku) <= 32 AND sku ~ '^[A-Za-z0-9-]+$')
  ),
  CONSTRAINT product_variants_default_sku_check CHECK (combination_key <> '' OR sku IS NULL),
  CONSTRAINT product_variants_price_check CHECK (price_cents IS NULL OR price_cents > 0),
  CONSTRAINT product_variants_sale_price_check CHECK (sale_price_cents IS NULL OR sale_price_cents > 0),
  CONSTRAINT product_variants_sale_below_price_check CHECK (
    sale_price_cents IS NULL OR price_cents IS NULL OR sale_price_cents < price_cents
  ),
  CONSTRAINT product_variants_stock_check CHECK (stock IS NULL OR stock >= 0),
  CONSTRAINT product_variants_threshold_check CHECK (low_stock_threshold IS NULL OR low_stock_threshold >= 1)
);

CREATE INDEX product_variants_product_id_idx ON product_variants (product_id);
CREATE INDEX product_variants_media_id_idx ON product_variants (media_id) WHERE media_id IS NOT NULL;

CREATE TRIGGER product_variants_set_updated_at
BEFORE UPDATE ON product_variants
FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE variant_option_values (
  product_id bigint NOT NULL,
  variant_id bigint NOT NULL,
  option_id bigint NOT NULL,
  option_value_id bigint NOT NULL,
  PRIMARY KEY (variant_id, option_id),
  CONSTRAINT variant_option_values_variant_fk
    FOREIGN KEY (product_id, variant_id)
    REFERENCES product_variants(product_id, id)
    ON DELETE CASCADE,
  CONSTRAINT variant_option_values_option_fk
    FOREIGN KEY (product_id, option_id)
    REFERENCES product_options(product_id, id)
    ON DELETE CASCADE,
  CONSTRAINT variant_option_values_value_fk
    FOREIGN KEY (option_id, option_value_id)
    REFERENCES product_option_values(option_id, id)
    ON DELETE CASCADE
);

CREATE INDEX variant_option_values_value_idx ON variant_option_values (option_value_id);

CREATE TABLE sku_registry (
  sku_key text NOT NULL,
  product_id bigint,
  variant_id bigint,
  CONSTRAINT sku_registry_pkey PRIMARY KEY (sku_key) DEFERRABLE INITIALLY IMMEDIATE,
  CONSTRAINT sku_registry_product_fk FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE,
  CONSTRAINT sku_registry_variant_fk FOREIGN KEY (variant_id) REFERENCES product_variants(id) ON DELETE CASCADE,
  CONSTRAINT sku_registry_owner_check CHECK (num_nonnulls(product_id, variant_id) = 1),
  CONSTRAINT sku_registry_key_check CHECK (sku_key = lower(sku_key) AND sku_key ~ '^[a-z0-9-]+$'),
  CONSTRAINT sku_registry_product_unique UNIQUE (product_id),
  CONSTRAINT sku_registry_variant_unique UNIQUE (variant_id)
);

CREATE FUNCTION sync_product_sku_registry()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  DELETE FROM sku_registry WHERE product_id = NEW.id;
  IF NEW.sku IS NOT NULL THEN
    INSERT INTO sku_registry (sku_key, product_id) VALUES (lower(NEW.sku), NEW.id);
  END IF;
  RETURN NEW;
END;
$$;

CREATE FUNCTION sync_variant_sku_registry()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  DELETE FROM sku_registry WHERE variant_id = NEW.id;
  IF NEW.sku IS NOT NULL THEN
    INSERT INTO sku_registry (sku_key, variant_id) VALUES (lower(NEW.sku), NEW.id);
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER products_sync_sku_registry
AFTER INSERT OR UPDATE OF sku ON products
FOR EACH ROW EXECUTE FUNCTION sync_product_sku_registry();

CREATE TRIGGER product_variants_sync_sku_registry
AFTER INSERT OR UPDATE OF sku ON product_variants
FOR EACH ROW EXECUTE FUNCTION sync_variant_sku_registry();
