### Fixed

- Stop a Transfer import or an agent copy to a joined server after a few minutes when the server
  stops answering. Before, the progress bar could stay at the same percent for up to 40 minutes with
  no error. Now the screen says that the upload stopped and asks you to check the connection and try
  again. When you choose the same file again within 30 minutes, the parts that the server already has
  are not sent again.
