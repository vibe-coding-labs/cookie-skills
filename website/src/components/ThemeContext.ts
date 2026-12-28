import { createContext, useContext } from "react";
import { PALETTES, type ColorScheme, type Palette } from "../theme";

/** The active palette, so inline-styled components follow the OS setting too. */
export const ThemeContext = createContext<{ scheme: ColorScheme; p: Palette }>({
  scheme: "dark",
  p: PALETTES.dark,
});

export function usePalette(): Palette {
  return useContext(ThemeContext).p;
}

export function useScheme(): ColorScheme {
  return useContext(ThemeContext).scheme;
}
