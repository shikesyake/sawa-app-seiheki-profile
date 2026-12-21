UPDATE items
SET url = replace(replace(url, 'kemono.su', 'kemono.cr'), 'kemono.party', 'kemono.cr'),
    domain = replace(replace(domain, 'kemono.su', 'kemono.cr'), 'kemono.party', 'kemono.cr'),
    dimension_basis = replace(replace(dimension_basis, 'kemono.su', 'kemono.cr'), 'kemono.party', 'kemono.cr')
WHERE domain LIKE '%.kemono.su' OR domain LIKE '%.kemono.party';
--> statement-breakpoint
DELETE FROM thumbnails
WHERE status = 'failed'
  AND item_id IN (SELECT id FROM items WHERE domain LIKE '%.kemono.cr');
--> statement-breakpoint
DELETE FROM item_metadata
WHERE status = 'failed'
  AND item_id IN (SELECT id FROM items WHERE domain LIKE '%.kemono.cr');
