import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  // Os termos do KLIPY exigem que a busca de GIFs saia do navegador, então a
  // chave precisa ir para o bundle do cliente (é inlined no build).
  env: {
    KLYPY_KEY: process.env.KLYPY_KEY ?? "",
  },
  // Toda sala usa a mesma página estática, que lê o código da URL no navegador.
  // Com uma rota dinâmica (/sala/[code]), cada link aberto invocaria uma função.
  async rewrites() {
    return [{ source: "/sala/:code", destination: "/sala" }];
  },
};

export default nextConfig;
