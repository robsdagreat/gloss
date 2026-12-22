import { render } from 'preact';
import '@fontsource/inter/300.css';
import '@fontsource/inter/400.css';
import '@fontsource/inter/500.css';
import '@fontsource/jetbrains-mono/400.css';
import './styles.css';
import { App } from './App';

render(<App />, document.getElementById('app')!);
