# Social preview

`social-preview.png` is the picture that GitHub shows when somebody shares a link to this repository. It has 1280 by
640 pixels. The two cards on its right side are parts of the app itself, with the example data of the demo.

GitHub does not read it from here. To use it, open **Settings** of the repository, find **Social preview**, select
**Edit**, then **Upload an image...**, and choose this file.

Draw it again when the icon, the budget box or the question about a change looks different, and then upload it:

```
node --disable-warning=ExperimentalWarning scripts/social-preview.ts
```

Its texts are at the top of that script. On Windows it gets the typeface that people see in the app there.
