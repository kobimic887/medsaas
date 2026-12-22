import React from "react";
import PropTypes from "prop-types";

export const MaterialTailwind = React.createContext(null);
MaterialTailwind.displayName = "MaterialTailwindContext";

export function reducer(state, action) {
  switch (action.type) {
    case "OPEN_SIDENAV": {
      return { ...state, openSidenav: action.value };
    }
    // Crossing the dock width: the sidebar opens beside the page when docked
    // and closes when it becomes a drawer. One action, so no render sees a mix.
    case "SIDENAV_DOCKED": {
      return { ...state, sidenavDocked: action.value, openSidenav: action.value };
    }
    case "SIDENAV_TYPE": {
      return { ...state, sidenavType: action.value };
    }
    case "SIDENAV_COLOR": {
      return { ...state, sidenavColor: action.value };
    }
    case "TRANSPARENT_NAVBAR": {
      return { ...state, transparentNavbar: action.value };
    }
    case "FIXED_NAVBAR": {
      return { ...state, fixedNavbar: action.value };
    }
    default: {
      throw new Error(`Unhandled action type: ${action.type}`);
    }
  }
}

// Must equal the Tailwind `2xl` screen in tailwind.config.cjs: the 2xl: classes
// dock the sidebar and reserve its margin at exactly this width.
export const SIDENAV_DOCK_MIN_WIDTH = 1536;

const dockQuery = () => window.matchMedia(`(min-width: ${SIDENAV_DOCK_MIN_WIDTH}px)`);

export function MaterialTailwindControllerProvider({ children }) {
  const [initiallyDocked] = React.useState(() => typeof window !== 'undefined' && dockQuery().matches);
  const initialState = {
    openSidenav: initiallyDocked, // Keep the workspace wide until the 2xl breakpoint.
    sidenavDocked: initiallyDocked,
    sidenavColor: "blue",
    sidenavType: "white",
    transparentNavbar: true,
    fixedNavbar: false,
  };

  const [controller, dispatch] = React.useReducer(reducer, initialState);
  
  // Act only when the width crosses the dock point. A phone keyboard or address
  // bar resizing the page must not close a drawer the user has open.
  React.useEffect(() => {
    const query = dockQuery();
    const handleChange = (event) => dispatch({ type: "SIDENAV_DOCKED", value: event.matches });
    query.addEventListener('change', handleChange);
    return () => query.removeEventListener('change', handleChange);
  }, []);
  const value = React.useMemo(
    () => [controller, dispatch],
    [controller, dispatch]
  );

  return (
    <MaterialTailwind.Provider value={value}>
      {children}
    </MaterialTailwind.Provider>
  );
}

export function useMaterialTailwindController() {
  const context = React.useContext(MaterialTailwind);

  if (!context) {
    throw new Error(
      "useMaterialTailwindController should be used inside the MaterialTailwindControllerProvider."
    );
  }

  return context;
}

MaterialTailwindControllerProvider.displayName = "/src/context/index.jsx";

MaterialTailwindControllerProvider.propTypes = {
  children: PropTypes.node.isRequired,
};

export const setOpenSidenav = (dispatch, value) =>
  dispatch({ type: "OPEN_SIDENAV", value });
export const setSidenavType = (dispatch, value) =>
  dispatch({ type: "SIDENAV_TYPE", value });
export const setSidenavColor = (dispatch, value) =>
  dispatch({ type: "SIDENAV_COLOR", value });
export const setTransparentNavbar = (dispatch, value) =>
  dispatch({ type: "TRANSPARENT_NAVBAR", value });
export const setFixedNavbar = (dispatch, value) =>
  dispatch({ type: "FIXED_NAVBAR", value });
