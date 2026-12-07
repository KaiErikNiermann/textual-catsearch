/** The Svelte page. */

import { mount } from "svelte";

import App from "./App.svelte";
import "./styles/index.css";

const target = document.querySelector("#app");
if (target === null) throw new Error("no #app in the page");
mount(App, { target });
