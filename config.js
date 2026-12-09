// Where the painter reads its files. dataBase can be a relative folder or a full URL on another host;
// the host must allow byte-range requests (GitHub Pages, S3, R2, nginx and http-server all do).
window.PAINTER_CONFIG = {
  dataBase: './data/',
  blockTiles: null,            // full URL of blocks.pmtiles if it is hosted apart from dataBase
  basemap: 'https://tiles.openfreemap.org/styles/positron',
  basemapDark: 'https://tiles.openfreemap.org/styles/dark',
  basemapStreets: 'https://tiles.openfreemap.org/styles/liberty',   // OpenStreetMap street map
  electionLabels: { COMP2426: '2024-26 composite' },
  populationLabels: { pop2025: '2025 estimate', popACS2024: 'ACS 2020-24 (as in DRA)', pop2020: '2020 census' }
};
