### Fixed

- An agent now waits longer for a web page that opens empty and shows its content a moment later, such
  as Shopify Admin. When the page is still empty, OpenBot tells the agent to wait for the content.
  Before, the agent could take the empty page for a failed sign-in.
