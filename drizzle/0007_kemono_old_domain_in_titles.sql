UPDATE items
SET title = replace(replace(title, 'kemono.su', 'kemono.cr'), 'kemono.party', 'kemono.cr')
WHERE title LIKE '%kemono.su%' OR title LIKE '%kemono.party%';
