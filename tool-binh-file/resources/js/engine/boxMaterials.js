export const PAPER_MATERIALS = {
  ivory: { name: 'Ivory Trắng (300gsm)', outer: 0xf8fafc, inner: 0xe2e8f0, edge: 0xe2e8f0, roughness: 0.55 },
  bristol: { name: 'Bristol Mịn (350gsm)', outer: 0xffffff, inner: 0xf1f5f9, edge: 0xe2e8f0, roughness: 0.45 },
  duplex: { name: 'Duplex Trắng/Xám', outer: 0xf8fafc, inner: 0x94a3b8, edge: 0x94a3b8, roughness: 0.65 },
  kraft: { name: 'Kraft Nâu (320gsm)', outer: 0xc29b6e, inner: 0xa67c52, edge: 0x8b6239, roughness: 0.85 },
  matteBlack: { name: 'Đen Nhám Cao Cấp', outer: 0x1e293b, inner: 0x0f172a, edge: 0x1e293b, roughness: 0.75 },
};

export const FINISH_MODES = {
  standard: { name: 'Giấy tự nhiên', roughnessMul: 1.0, metalness: 0.02 },
  matte: { name: 'Cán mờ (Matte)', roughnessMul: 1.15, metalness: 0.01 },
  gloss: { name: 'Cán bóng (Gloss)', roughnessMul: 0.35, metalness: 0.04, coat: 0.5 },
  uv: { name: 'Phủ UV bóng', roughnessMul: 0.52, metalness: 0.02, coat: 1 },
  foilGold: { name: 'Ép kim Vàng (Foil)', roughnessMul: 0.22, metalness: 0.72, tint: 0xfbbf24 },
  foilSilver: { name: 'Ép kim Bạc (Foil)', roughnessMul: 0.2, metalness: 0.78, tint: 0xe2e8f0 },
};
