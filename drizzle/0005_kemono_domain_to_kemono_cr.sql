UPDATE items
SET url = replace(replace(url, 'kemono.su', 'kemono.cr'), 'kemono.party', 'kemono.cr'),
    domain = 'kemono.cr',
    dimension_basis = replace(replace(dimension_basis, 'kemono.su', 'kemono.cr'), 'kemono.party', 'kemono.cr')
WHERE domain IN ('kemono.su', 'kemono.party');
--> statement-breakpoint
DELETE FROM thumbnails
WHERE status = 'failed'
  AND item_id IN (SELECT id FROM items WHERE domain = 'kemono.cr');
--> statement-breakpoint
DELETE FROM item_metadata
WHERE status = 'failed'
  AND item_id IN (SELECT id FROM items WHERE domain = 'kemono.cr');
