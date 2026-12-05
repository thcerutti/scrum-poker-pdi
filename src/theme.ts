"use client";
import { createTheme, type Shadows } from "@mui/material/styles";

/**
 * Tema sempre escuro, com um único acento.
 * A paleta do MUI precisa de hex (ele deriva tons claros e escuros a partir
 * dela), então os valores abaixo espelham os tokens de src/styles/tokens.css.
 * Nos estilos de componente, use sempre as variáveis --sp-*.
 */
const COLORS = {
  pagina: "#0A1730", // --sp-superficie
  cartao: "#203460", // --sp-superficie-elevada
  borda: "#3A5285", // --sp-borda
  texto: "#FFFFFF", // --sp-texto
  textoSecundario: "#D1D1D1",
  acento: "#00B856", // --sp-acento
};

const pill = "var(--sp-raio-pill)";

export const theme = createTheme({
  cssVariables: true,
  palette: {
    mode: "dark",
    primary: { main: COLORS.acento, contrastText: COLORS.pagina },
    background: { default: COLORS.pagina, paper: COLORS.cartao },
    text: { primary: COLORS.texto, secondary: COLORS.textoSecundario },
    divider: COLORS.borda,
  },
  // A elevação é borda de 1px, nunca sombra.
  shadows: Array(25).fill("none") as Shadows,
  shape: { borderRadius: 8 },
  typography: {
    fontFamily: "var(--font-nunito-sans), Roboto, 'Segoe UI', system-ui, sans-serif",
    fontWeightLight: 300,
    fontWeightRegular: 300,
    fontWeightMedium: 700,
    fontWeightBold: 700,
    h4: { fontWeight: 700, letterSpacing: "-0.01em" },
    h5: { fontWeight: 700, letterSpacing: "-0.01em" },
    h6: { fontWeight: 700, letterSpacing: "-0.01em" },
    body1: { fontWeight: 300 },
    body2: { fontWeight: 300 },
    caption: { fontWeight: 300 },
    overline: { fontWeight: 700, letterSpacing: "0.14em" },
    button: { fontWeight: 700, textTransform: "uppercase", letterSpacing: "0.14em", fontSize: "0.8125rem" },
  },
  components: {
    MuiPaper: {
      styleOverrides: {
        root: {
          backgroundImage: "none",
          backgroundColor: "var(--sp-superficie-elevada)",
          border: "var(--sp-borda-1) solid var(--sp-borda-elevada)",
          borderRadius: 20,
        },
      },
    },
    MuiAppBar: {
      styleOverrides: {
        root: {
          // Cabeçalho é faixa de serviço: superfície chapada, separada por divisor.
          backgroundColor: "var(--sp-superficie)",
          border: 0,
          borderBottom: "var(--sp-borda-1) solid var(--sp-borda)",
          borderRadius: 0,
        },
      },
    },
    MuiButton: {
      defaultProps: { disableElevation: true },
      styleOverrides: {
        root: {
          borderRadius: pill,
          transition: "background-color var(--sp-mov-2) var(--sp-mov-curva), border-color var(--sp-mov-2) var(--sp-mov-curva), opacity var(--sp-mov-2) var(--sp-mov-curva)",
          "&.Mui-focusVisible": {
            outline: "var(--sp-foco-largura) solid var(--sp-foco)",
            outlineOffset: "var(--sp-foco-deslocamento)",
          },
        },
        contained: {
          backgroundColor: "var(--sp-acento)",
          color: "var(--sp-texto-inverso)",
          "&:hover": { backgroundColor: "var(--sp-acento)", opacity: 0.88 },
          "&.Mui-disabled": {
            backgroundColor: "var(--sp-acento)",
            color: "var(--sp-texto-inverso)",
            opacity: 0.4,
          },
        },
        // Contorno sempre no acento; dentro do cartão o texto fica branco.
        outlined: {
          borderColor: "var(--sp-acento)",
          color: "var(--sp-texto)",
          "&:hover": {
            borderColor: "var(--sp-acento)",
            backgroundColor: "color-mix(in srgb, var(--sp-acento) 14%, transparent)",
          },
        },
        text: {
          color: "var(--sp-texto)",
          "&:hover": { backgroundColor: "color-mix(in srgb, var(--sp-acento) 14%, transparent)" },
        },
      },
    },
    MuiIconButton: {
      styleOverrides: {
        root: { "&.Mui-focusVisible": { outline: "var(--sp-foco-largura) solid var(--sp-foco)" } },
      },
    },
    MuiChip: {
      styleOverrides: {
        root: {
          borderRadius: pill,
          backgroundColor: "transparent",
          border: "var(--sp-borda-1) solid var(--sp-acento-tag-borda)",
          color: "var(--sp-texto)",
          fontWeight: 700,
        },
        avatar: {
          backgroundColor: "var(--sp-acento)",
          color: "var(--sp-texto-inverso)",
          fontWeight: 700,
        },
      },
    },
    MuiLinearProgress: {
      styleOverrides: {
        root: { backgroundColor: "var(--sp-borda)" },
        bar: { backgroundColor: "var(--sp-acento-area-elevada)" },
      },
    },
    MuiTooltip: {
      styleOverrides: {
        tooltip: {
          backgroundColor: "var(--sp-superficie-elevada-2)",
          border: "var(--sp-borda-1) solid var(--sp-borda)",
          color: "var(--sp-texto)",
          fontSize: "0.875rem",
          fontWeight: 300,
        },
        arrow: { color: "var(--sp-superficie-elevada-2)" },
      },
    },
    MuiSnackbarContent: {
      styleOverrides: {
        root: {
          backgroundColor: "var(--sp-superficie-elevada-2)",
          border: "var(--sp-borda-1) solid var(--sp-acento)",
          color: "var(--sp-texto)",
          borderRadius: 8,
        },
      },
    },
    MuiOutlinedInput: {
      styleOverrides: {
        notchedOutline: { borderColor: "var(--sp-borda)" },
        root: {
          "&:hover .MuiOutlinedInput-notchedOutline": { borderColor: "var(--sp-acento)" },
          "&.Mui-focused .MuiOutlinedInput-notchedOutline": { borderColor: "var(--sp-acento)" },
        },
      },
    },
    // Rótulo focado fica branco: texto no tom de acento sobre o cartão é proibido.
    MuiInputLabel: {
      styleOverrides: { root: { "&.Mui-focused": { color: "var(--sp-texto)" } } },
    },
    MuiDialog: {
      styleOverrides: { paper: { backgroundColor: "var(--sp-superficie-elevada)" } },
    },
    MuiBackdrop: {
      styleOverrides: {
        root: {
          "&:not(.MuiBackdrop-invisible)": {
            backgroundColor: "color-mix(in srgb, var(--sp-superficie) 75%, transparent)",
          },
        },
      },
    },
  },
});
