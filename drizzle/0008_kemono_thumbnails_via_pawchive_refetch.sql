DELETE FROM thumbnails
WHERE status = 'failed'
  AND item_id IN (
    SELECT id FROM items
    WHERE domain = 'kemono.cr' OR domain LIKE '%.kemono.cr'
       OR domain = 'pawchive.pw' OR domain LIKE '%.pawchive.pw'
  );
