### Fixed

- Open the Vault fast when it holds many saved items. Before, the Vault made a row for each item in
  each tab at the same time, so a Vault with about 1,100 logins stopped the window for many seconds.
  Now the Vault makes only the selected tab, and in a list of more than 100 items it draws only the
  rows near the visible area.
