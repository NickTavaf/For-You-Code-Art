# for you

A little animated message made of words: a bouquet grows, then

- **tap** — the flowers turn into a beating heart (tap again to go back)
- **double tap** — it becomes "I love you"
- **double tap again** — back to the flowers or the heart

Everything is drawn with text characters in a plain web page: no libraries, no build step.

## Files

| file         | what it is                                   |
|--------------|----------------------------------------------|
| `index.html` | the page and all of the animation            |
| `engine.js`  | the small text-rendering engine it runs on   |
| `style.css`  | page styles                                  |

## Try it on your computer

Double-click `index.html` to open it in a browser. In VS Code you can also use the
**Live Server** extension: right-click `index.html` → *Open with Live Server*.

## Put it online with GitHub Pages

1. Create a new repository on GitHub (for example `for-you`).
2. Upload these files to it, or from this folder in VS Code's terminal:

   ```bash
   git init
   git add .
   git commit -m "for you"
   git branch -M main
   git remote add origin https://github.com/YOUR-USERNAME/for-you.git
   git push -u origin main
   ```

3. On GitHub, open the repository's **Settings → Pages**, set **Source** to
   *Deploy from a branch*, choose `main` and `/ (root)`, and save.
4. After a minute the page is live at `https://YOUR-USERNAME.github.io/for-you/`.
   Send that link: it opens on any phone or computer.

Anyone with the link can open the page, and on a free GitHub account the repository is public.
