export default process.env.PANNA_STATIC_DEMO === '1' ? { output:'export', assetPrefix:'/kickoff-assets', images:{unoptimized:true}, experimental:{cpus:2} } : {};
