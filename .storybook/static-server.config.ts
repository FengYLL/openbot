import { defineConfig, type Plugin } from "vite";
import { chatVisualPages } from "./chat-visual-pages";
import { stopWhenIdle } from "./idle-stop";

export default defineConfig({
  appType: "mpa",
  plugins: [sendWithoutCompression(), chatVisualPages(), stopWhenIdle()],
});

function sendWithoutCompression(): Plugin {
  return {
    name: "openbot-storybook-no-compression",
    configurePreviewServer(server) {
      server.middlewares.use((request, _response, next) => {
        delete request.headers["accept-encoding"];
        next();
      });
    },
  };
}
