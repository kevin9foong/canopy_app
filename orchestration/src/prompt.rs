//! What an agent reads: the text of the task, and its images. A marker such
//! as `[Image #2]` in the text is the place where the person pasted one.
use anyhow::{Context, Result};
use canopy_scheduler::Image;
use std::ops::Range;

pub struct Prompt<'a> {
    /// The words of the person. Only a marker in here is a place.
    pub instruction: &'a str,
    /// What Canopy adds after them, such as the results of earlier tasks.
    pub results: &'a str,
    pub images: &'a [Image],
}

fn markers(text: &str) -> Vec<(Range<usize>, u32)> {
    const START: &str = "[Image #";
    text.match_indices(START)
        .filter_map(|(at, _)| {
            let number = &text[at + START.len()..];
            let end = number.find(']')?;
            let range = at..at + START.len() + end + 1;
            Some((range, number[..end].parse().ok()?))
        })
        .collect()
}

fn lost(image: &Image) -> String {
    format!("An image of this task cannot be read: {}", image.path)
}

impl Prompt<'_> {
    /// Codex gets the images as arguments. It names them `[Image #1]`,
    /// `[Image #2]` in that order, so the markers get the same numbers. They
    /// differ after the person removed an image.
    fn codex(&self) -> Result<String> {
        for image in self.images {
            std::fs::File::open(&image.path).with_context(|| lost(image))?;
        }
        let mut text = String::new();
        let mut end = 0;
        for (range, number) in markers(self.instruction) {
            let place = self.images.iter().position(|i| i.number == number);
            if let Some(place) = place {
                text += &self.instruction[end..range.start];
                text += &format!("[Image #{}]", place + 1);
                end = range.end;
            }
        }
        Ok(text + &self.instruction[end..] + self.results)
    }

    /// Claude Code gets the path of each image after the text, under the
    /// name of its marker.
    fn claude(&self) -> Result<String> {
        let mut text = format!("{}{}", self.instruction, self.results);
        for (at, image) in self.images.iter().enumerate() {
            std::fs::File::open(&image.path).with_context(|| lost(image))?;
            text += if at == 0 { "\n\n" } else { "\n" };
            text += &format!("[Image #{}]: {}", image.number, image.path);
        }
        Ok(text)
    }

    /// The last arguments of the command line of an agent.
    pub fn args(&self, provider: &str) -> Result<Vec<String>> {
        let (mut args, text) = match provider {
            "codex" => {
                let image = |image: &Image| format!("--image={}", image.path);
                (self.images.iter().map(image).collect(), self.codex()?)
            }
            _ => (Vec::new(), self.claude()?),
        };
        // A prompt can start with a dash.
        args.extend(["--".into(), text]);
        Ok(args)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Images 2 and 3, as after the person removed the first one.
    fn images(name: &str) -> (std::path::PathBuf, Vec<Image>) {
        let dir = std::env::temp_dir().join(format!("canopy-{name}-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let images = [2, 3].map(|number| {
            let path = dir.join(format!("{number}.png"));
            std::fs::write(&path, number.to_string()).unwrap();
            let path = path.to_str().unwrap().to_owned();
            Image { number, path }
        });
        (dir, images.into())
    }

    #[test]
    fn each_image_has_the_number_of_its_marker() {
        let (dir, images) = images("prompt-places");
        // The answer of an earlier agent does not place an image. An image
        // whose marker is gone still goes with the prompt.
        let prompt = Prompt {
            instruction: "/fix 雪 [Image #3] [Image #9] [Image #] like [Image #3]",
            results: "\n\nEarlier: [Image #2]",
            images: &images,
        };
        let [two, three] = [2, 3].map(|n| dir.join(format!("{n}.png")).display().to_string());
        assert_eq!(
            prompt.args("claude").unwrap(),
            [
                "--".to_owned(),
                format!(
                    "/fix 雪 [Image #3] [Image #9] [Image #] like [Image #3]\n\nEarlier: [Image #2]\n\n[Image #2]: {two}\n[Image #3]: {three}"
                ),
            ]
        );
        assert_eq!(
            prompt.args("codex").unwrap(),
            [
                format!("--image={two}"),
                format!("--image={three}"),
                "--".into(),
                "/fix 雪 [Image #2] [Image #9] [Image #] like [Image #2]\n\nEarlier: [Image #2]"
                    .into(),
            ]
        );
        std::fs::remove_file(&two).unwrap();
        for provider in ["claude", "codex"] {
            let error = prompt.args(provider).unwrap_err().to_string();
            assert_eq!(
                error,
                format!("An image of this task cannot be read: {two}")
            );
        }
        std::fs::remove_dir_all(dir).unwrap();
    }
}
