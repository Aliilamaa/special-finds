CREATE FUNCTION prevent_concurrent_category_cycle()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('special-finds-category-hierarchy', 0));

  IF NEW.parent_id IS NULL THEN
    RETURN NEW;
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

CREATE CONSTRAINT TRIGGER categories_prevent_concurrent_cycle
AFTER INSERT OR UPDATE OF parent_id ON categories
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION prevent_concurrent_category_cycle();
