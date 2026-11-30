fn main() {
    let mut arguments = std::env::args().skip(1);
    if arguments.next().as_deref() == Some("mcp") {
        let flag = arguments.next();
        let library_path = arguments.next();
        if flag.as_deref() != Some("--library")
            || library_path.is_none()
            || arguments.next().is_some()
        {
            eprintln!("Usage: Selarite mcp --library <library-path>");
            std::process::exit(2);
        }
        if let Err(error) =
            selarite_lib::run_mcp_server(&library_path.expect("library path was checked"))
        {
            eprintln!("Selarite MCP: {error}");
            std::process::exit(1);
        }
        return;
    }
    selarite_lib::run();
}
