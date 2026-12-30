-- profiles uses column-level grants, so a new column is unreadable to browser
-- roles until it is granted. ig_auth_flow was added without one, which made the
-- Connections page's whole profile query fail and show Instagram as disconnected.
-- Read only, and RLS still limits each user to their own row.
grant select (ig_auth_flow) on profiles to authenticated;
